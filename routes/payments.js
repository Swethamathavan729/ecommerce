const express = require('express');
const Razorpay = require('razorpay');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const FREE_DELIVERY_THRESHOLD = 999;
const LOCAL_DELIVERY_FEE = 40;

function getRazorpayClient() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    const err = new Error('Online payment is not configured on this server yet.');
    err.code = 'RAZORPAY_NOT_CONFIGURED';
    throw err;
  }
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

// Step 1 of online checkout: recompute the cart total from the database
// (never from anything the client sends), open a Razorpay order for that
// exact amount, and lock the priced line items in pending_payments so the
// eventual order can be created from THIS snapshot - not re-trusted from
// the client a second time after payment succeeds.
router.post('/create-order', requireAuth, async (req, res) => {
  const { items } = req.body;
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty.' });
  }

  let subtotal = 0;
  const lineItems = [];
  for (const item of items) {
    const product = db.prepare('SELECT id, name, price, weight FROM products WHERE id = ?').get(item.id);
    if (!product) return res.status(400).json({ error: `Product ${item.id} no longer exists.` });
    const qty = Math.max(1, parseInt(item.qty, 10) || 1);
    subtotal += product.price * qty;
    lineItems.push({ id: product.id, name: product.name, price: product.price, weight: product.weight, qty });
  }

  const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : LOCAL_DELIVERY_FEE;
  const total = subtotal + deliveryFee;

  let razorpayOrder;
  try {
    const client = getRazorpayClient();
    razorpayOrder = await client.orders.create({
      amount: Math.round(total * 100), // Razorpay wants the amount in paise
      currency: 'INR',
      receipt: 'asm_' + Date.now(),
      notes: { userId: String(req.user.id) }
    });
  } catch (err) {
    if (err.code === 'RAZORPAY_NOT_CONFIGURED') {
      return res.status(503).json({ error: err.message });
    }
    console.error('Razorpay order creation failed:', err);
    return res.status(502).json({ error: 'Could not start the payment. Please try again in a moment.' });
  }

  db.prepare(
    `INSERT INTO pending_payments (razorpay_order_id, user_id, items_json, subtotal, delivery_fee, total)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(razorpayOrder.id, req.user.id, JSON.stringify(lineItems), subtotal, deliveryFee, total);

  res.json({
    razorpayOrderId: razorpayOrder.id,
    amount: razorpayOrder.amount,
    currency: razorpayOrder.currency,
    keyId: process.env.RAZORPAY_KEY_ID, // the PUBLIC key - safe to send to the browser
    total
  });
});

module.exports = router;
