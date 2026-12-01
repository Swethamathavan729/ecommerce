const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const db = require('../db');
const { signToken, setSessionCookie, clearSessionCookie, requireAuth, optionalAuth: requireAuthOptional } = require('../middleware/auth');

const router = express.Router();

// Writes one row to login_history. Never throws - a logging problem must not
// break sign-in itself.
function recordAuthEvent(req, { userId = null, mobile, event }) {
  try {
    db.prepare(
      'INSERT INTO login_history (user_id, mobile, event, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)'
    ).run(userId, String(mobile || ''), event, req.ip || '', String(req.get('user-agent') || '').slice(0, 300));
    if (userId && (event === 'login' || event === 'register')) {
      db.prepare("UPDATE users SET last_login_at = datetime('now'), login_count = login_count + 1 WHERE id = ?").run(userId);
    }
  } catch (e) {
    console.error('Could not record auth event:', e.message);
  }
}

// Brute-force protection on the two sensitive endpoints.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in a few minutes.' }
});

const mobileRule = body('mobile')
  .trim()
  .matches(/^[0-9]{10}$/)
  .withMessage('Mobile number must be exactly 10 digits.');

const passwordRule = body('password')
  .isLength({ min: 8 })
  .withMessage('Password must be at least 8 characters long.');

// --- REGISTER ---------------------------------------------------------
// IMPORTANT: role is NEVER read from req.body. Every new account is a
// 'customer'. There is no field, hidden or otherwise, that a client can
// send to become admin. Admins only ever come from scripts/seed-admin.js
// or from an existing admin promoting someone via /api/admin/users/:id/role.
router.post(
  '/register',
  authLimiter,
  [
    body('name').trim().isLength({ min: 2, max: 80 }).withMessage('Please enter your name.'),
    mobileRule,
    passwordRule,
    body('address').optional().trim().isLength({ max: 300 })
  ],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { name, mobile, password, address } = req.body;

    const existing = db.prepare('SELECT id FROM users WHERE mobile = ?').get(mobile);
    if (existing) {
      return res.status(409).json({ error: 'An account with this mobile number already exists. Please log in instead.' });
    }

    const passwordHash = bcrypt.hashSync(password, 12);

    const result = db
      .prepare('INSERT INTO users (name, mobile, password_hash, address, role) VALUES (?, ?, ?, ?, ?)')
      .run(name, mobile, passwordHash, address || '', 'customer');

    recordAuthEvent(req, { userId: result.lastInsertRowid, mobile, event: 'register' });

    const token = signToken(result.lastInsertRowid);
    setSessionCookie(res, token);

    res.status(201).json({
      user: { id: result.lastInsertRowid, name, mobile, address: address || '', role: 'customer' }
    });
  }
);

// --- LOGIN --------------------------------------------------------------
router.post(
  '/login',
  authLimiter,
  [mobileRule, body('password').notEmpty().withMessage('Password is required.')],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { mobile, password } = req.body;
    const user = db.prepare('SELECT * FROM users WHERE mobile = ?').get(mobile);

    // Same generic error whether the mobile doesn't exist or the password is
    // wrong - this avoids leaking which mobile numbers are registered.
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      recordAuthEvent(req, { userId: user ? user.id : null, mobile, event: 'failed_login' });
      return res.status(401).json({ error: 'Invalid mobile number or password.' });
    }

    recordAuthEvent(req, { userId: user.id, mobile, event: 'login' });

    const token = signToken(user.id);
    setSessionCookie(res, token);

    res.json({
      user: { id: user.id, name: user.name, mobile: user.mobile, address: user.address, role: user.role }
    });
  }
);

// --- LOGOUT ---------------------------------------------------------------
router.post('/logout', requireAuthOptional, (req, res) => {
  if (req.user) recordAuthEvent(req, { userId: req.user.id, mobile: req.user.mobile, event: 'logout' });
  clearSessionCookie(res);
  res.json({ ok: true });
});

// --- CURRENT USER -----------------------------------------------------
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
