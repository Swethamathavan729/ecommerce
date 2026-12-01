const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Everything here requires an authenticated admin, re-verified against the
// database on every request (same pattern as routes/admin.js).
router.use(requireAuth, requireAdmin);

function isValidMonth(m) {
  return typeof m === 'string' && /^\d{4}-\d{2}$/.test(m);
}

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function previousMonth(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

// --- MONTHLY SALES REPORT --------------------------------------------
// GET /api/admin/analytics/sales-report?month=YYYY-MM
router.get('/sales-report', (req, res) => {
  const month = isValidMonth(req.query.month) ? req.query.month : currentMonth();
  const prevMonth = previousMonth(month);

  const orders = db.prepare(`SELECT * FROM orders WHERE strftime('%Y-%m', created_at) = ? ORDER BY created_at ASC`).all(month);
  const prevOrders = db.prepare(`SELECT total FROM orders WHERE strftime('%Y-%m', created_at) = ?`).all(prevMonth);

  const totalOrders = orders.length;
  const totalRevenue = round2(orders.reduce((sum, o) => sum + o.total, 0));
  const avgOrderValue = totalOrders ? round2(totalRevenue / totalOrders) : 0;

  const prevRevenue = round2(prevOrders.reduce((sum, o) => sum + o.total, 0));
  const revenueGrowthPct = prevRevenue > 0 ? round2(((totalRevenue - prevRevenue) / prevRevenue) * 100) : null;

  // Revenue broken down by day, and by product category
  const byDayMap = {};
  const byCategoryMap = {};
  const productCache = {}; // avoid re-querying the same product id repeatedly

  for (const o of orders) {
    const day = o.created_at.slice(0, 10);
    if (!byDayMap[day]) byDayMap[day] = { date: day, revenue: 0, orders: 0 };
    byDayMap[day].revenue += o.total;
    byDayMap[day].orders += 1;

    let items;
    try {
      items = JSON.parse(o.items_json);
    } catch (e) {
      items = [];
    }

    for (const item of items) {
      if (!(item.id in productCache)) {
        const p = db.prepare('SELECT category FROM products WHERE id = ?').get(item.id);
        productCache[item.id] = p ? p.category : 'other';
      }
      const cat = productCache[item.id];
      if (!byCategoryMap[cat]) byCategoryMap[cat] = { category: cat, revenue: 0, qty: 0 };
      byCategoryMap[cat].revenue += item.price * item.qty;
      byCategoryMap[cat].qty += item.qty;
    }
  }

  const revenueByDay = Object.values(byDayMap)
    .map(d => ({ ...d, revenue: round2(d.revenue) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const revenueByCategory = Object.values(byCategoryMap)
    .map(c => ({ ...c, revenue: round2(c.revenue) }))
    .sort((a, b) => b.revenue - a.revenue);

  res.json({
    month,
    totalOrders,
    totalRevenue,
    avgOrderValue,
    previousMonth: { month: prevMonth, totalRevenue: prevRevenue, totalOrders: prevOrders.length },
    revenueGrowthPct,
    revenueByDay,
    revenueByCategory
  });
});

// --- FREQUENTLY PURCHASED PRODUCTS -------------------------------------
// GET /api/admin/analytics/top-products?limit=10&month=YYYY-MM (month optional -> all-time)
router.get('/top-products', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
  const month = isValidMonth(req.query.month) ? req.query.month : null;

  const orders = month
    ? db.prepare(`SELECT items_json FROM orders WHERE strftime('%Y-%m', created_at) = ?`).all(month)
    : db.prepare('SELECT items_json FROM orders').all();

  const agg = {}; // productId -> { id, name, totalQty, totalRevenue, orderCount }

  for (const o of orders) {
    let items;
    try {
      items = JSON.parse(o.items_json);
    } catch (e) {
      items = [];
    }
    const seenInOrder = new Set();
    for (const item of items) {
      if (!agg[item.id]) {
        agg[item.id] = { id: item.id, name: item.name, totalQty: 0, totalRevenue: 0, orderCount: 0 };
      }
      agg[item.id].totalQty += item.qty;
      agg[item.id].totalRevenue += item.price * item.qty;
      if (!seenInOrder.has(item.id)) {
        agg[item.id].orderCount += 1;
        seenInOrder.add(item.id);
      }
    }
  }

  const products = Object.values(agg)
    .map(p => ({ ...p, totalRevenue: round2(p.totalRevenue) }))
    .sort((a, b) => b.totalQty - a.totalQty)
    .slice(0, limit);

  res.json({ month: month || 'all-time', totalOrdersAnalyzed: orders.length, products });
});

// --- MARKET BASKET ANALYSIS --------------------------------------------
// GET /api/admin/analytics/market-basket?limit=15
// For every pair of products that has appeared together in an order, this
// computes:
//   support    - fraction of ALL orders containing both products
//   confidence - P(also bought B | bought A), and vice versa
//   lift       - how much more likely B is when A is bought, vs baseline.
//                lift > 1 means the products are genuinely associated,
//                not just both popular.
router.get('/market-basket', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 15, 1), 50);
  const orders = db.prepare('SELECT items_json FROM orders').all();
  const totalOrders = orders.length;

  const itemCounts = {};
  const itemNames = {};
  const pairCounts = {};

  for (const o of orders) {
    let items;
    try {
      items = JSON.parse(o.items_json);
    } catch (e) {
      items = [];
    }
    const uniqueIds = [...new Set(items.map(i => i.id))];

    uniqueIds.forEach(id => {
      itemCounts[id] = (itemCounts[id] || 0) + 1;
      if (!itemNames[id]) {
        const found = items.find(i => i.id === id);
        if (found) itemNames[id] = found.name;
      }
    });

    for (let i = 0; i < uniqueIds.length; i++) {
      for (let j = i + 1; j < uniqueIds.length; j++) {
        const [a, b] = [uniqueIds[i], uniqueIds[j]].sort();
        const key = a + '|' + b;
        pairCounts[key] = (pairCounts[key] || 0) + 1;
      }
    }
  }

  // With very few orders almost nothing repeats - relax the minimum
  // co-occurrence threshold so the report isn't just empty on a new store.
  const minCount = totalOrders < 15 ? 1 : 2;

  const pairs = Object.entries(pairCounts)
    .filter(([, count]) => count >= minCount)
    .map(([key, count]) => {
      const [a, b] = key.split('|');
      const support = totalOrders ? count / totalOrders : 0;
      const confidenceAtoB = itemCounts[a] ? count / itemCounts[a] : 0;
      const confidenceBtoA = itemCounts[b] ? count / itemCounts[b] : 0;
      const lift = itemCounts[a] && itemCounts[b] && totalOrders
        ? (count * totalOrders) / (itemCounts[a] * itemCounts[b])
        : 0;

      return {
        productA: { id: a, name: itemNames[a] || a },
        productB: { id: b, name: itemNames[b] || b },
        timesBoughtTogether: count,
        support: round3(support),
        confidenceAtoB: round3(confidenceAtoB),
        confidenceBtoA: round3(confidenceBtoA),
        lift: round2(lift)
      };
    })
    .sort((x, y) => y.lift - x.lift || y.timesBoughtTogether - x.timesBoughtTogether)
    .slice(0, limit);

  res.json({ totalOrdersAnalyzed: totalOrders, pairs });
});

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function round3(n) {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

module.exports = router;
