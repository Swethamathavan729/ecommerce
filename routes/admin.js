const express = require('express');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Everything in this file requires an authenticated admin, re-verified
// against the database on every single request.
router.use(requireAuth, requireAdmin);

router.get('/users', (req, res) => {
  const users = db.prepare('SELECT id, name, mobile, address, role, created_at FROM users ORDER BY created_at DESC').all();
  res.json({ users });
});

// Customer directory: contact details plus order stats and sign-in activity.
router.get('/customers', (req, res) => {
  const customers = db.prepare(`
    SELECT u.id, u.name, u.mobile, u.address, u.role, u.created_at AS createdAt,
           u.last_login_at AS lastLoginAt, u.login_count AS loginCount,
           COUNT(o.id) AS orderCount,
           COALESCE(SUM(o.total), 0) AS totalSpent,
           MAX(o.created_at) AS lastOrderAt
    FROM users u
    LEFT JOIN orders o ON o.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `).all();
  res.json({ customers });
});

// Sign-in log. Optional filters: ?event=login|failed_login|register|logout
// &userId=<id>&limit=<n> (default 200, max 1000).
router.get('/login-history', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
  const where = [];
  const params = [];
  if (['register', 'login', 'failed_login', 'logout'].includes(req.query.event)) {
    where.push('h.event = ?'); params.push(req.query.event);
  }
  if (req.query.userId && /^\d+$/.test(req.query.userId)) {
    where.push('h.user_id = ?'); params.push(Number(req.query.userId));
  }
  const rows = db.prepare(`
    SELECT h.id, h.user_id AS userId, u.name, h.mobile, h.event,
           h.ip_address AS ip, h.user_agent AS userAgent, h.created_at AS createdAt
    FROM login_history h
    LEFT JOIN users u ON u.id = h.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY h.id DESC
    LIMIT ?
  `).all(...params, limit);
  res.json({ history: rows });
});

// The ONLY way (besides the seed script) that a customer can become an
// admin: an existing, authenticated admin explicitly promotes them here.
router.patch('/users/:id/role', (req, res) => {
  const { role } = req.body;
  if (!['customer', 'admin'].includes(role)) {
    return res.status(400).json({ error: "Role must be 'customer' or 'admin'." });
  }

  // Prevent an admin from locking everyone out by demoting themselves when
  // they're the last remaining admin.
  if (String(req.user.id) === String(req.params.id) && role !== 'admin') {
    const adminCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
    if (adminCount <= 1) {
      return res.status(400).json({ error: 'You are the last admin - promote someone else before demoting yourself.' });
    }
  }

  const result = db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'User not found.' });

  const user = db.prepare('SELECT id, name, mobile, address, role FROM users WHERE id = ?').get(req.params.id);
  res.json({ user });
});

module.exports = router;
