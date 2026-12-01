const jwt = require('jsonwebtoken');
const db = require('../db');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is not set. Copy .env.example to .env and set a real secret.');
}

const COOKIE_NAME = 'asm_session';

function signToken(userId) {
  return jwt.sign({ sub: userId }, JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  });
}

function setSessionCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,                 // JS on the page can never read this
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',             // mitigates CSRF for this same-origin app
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME);
}

// requireAuth: verifies the JWT, then loads the CURRENT user record from the
// database on every request. This is deliberate: it means a user's role is
// always checked live against the database, not trusted from token contents
// or anything the client sends. If an admin is demoted mid-session, their
// very next request loses admin access immediately.
function requireAuth(req, res, next) {
  const token = req.cookies ? req.cookies[COOKIE_NAME] : null;
  if (!token) {
    return res.status(401).json({ error: 'Not logged in.' });
  }

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
  }

  const user = db.prepare('SELECT id, name, mobile, address, role FROM users WHERE id = ?').get(payload.sub);
  if (!user) {
    return res.status(401).json({ error: 'Account no longer exists. Please log in again.' });
  }

  req.user = user; // { id, name, mobile, address, role }
  next();
}

// requireAdmin: must be used AFTER requireAuth. Role comes from req.user,
// which requireAuth just re-fetched from the database - never from
// anything the client submitted in the request body/headers/cookie payload.
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required.' });
  }
  next();
}

// optionalAuth: attaches req.user if a valid session exists, but does not
// block the request if there isn't one (used for e.g. product listing pages
// that behave the same for guests and logged-in users).
function optionalAuth(req, res, next) {
  const token = req.cookies ? req.cookies[COOKIE_NAME] : null;
  if (!token) return next();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT id, name, mobile, address, role FROM users WHERE id = ?').get(payload.sub);
    if (user) req.user = user;
  } catch (err) {
    // ignore invalid/expired token for optional auth
  }
  next();
}

module.exports = {
  signToken,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  requireAdmin,
  optionalAuth,
  COOKIE_NAME
};
