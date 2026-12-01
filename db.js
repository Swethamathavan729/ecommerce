const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'store.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// --- Schema ---------------------------------------------------------------
// Note: role is NEVER writable by any public-facing route. It can only be
// set by scripts/seed-admin.js (server-side, requires filesystem/env access)
// or by an already-authenticated admin via PATCH /api/admin/users/:id/role.
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  mobile        TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  address       TEXT DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer','admin')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  price       REAL NOT NULL,
  mrp         REAL,
  weight      TEXT,
  rating      REAL DEFAULT 5.0,
  reviews     INTEGER DEFAULT 0,
  badge       TEXT,
  image       TEXT,
  description TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code        TEXT NOT NULL UNIQUE,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  customer_name     TEXT NOT NULL,
  phone             TEXT NOT NULL,
  address           TEXT NOT NULL,
  pincode           TEXT NOT NULL,
  items_json        TEXT NOT NULL,
  subtotal          REAL NOT NULL,
  delivery_fee      REAL NOT NULL,
  total             REAL NOT NULL,
  payment_method    TEXT NOT NULL,
  payment_status    TEXT NOT NULL DEFAULT 'cod',
  razorpay_order_id   TEXT,
  razorpay_payment_id TEXT,
  status            TEXT NOT NULL DEFAULT 'Order Received',
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Holds the server-computed cart (locked prices/total) for the short window
-- between "customer clicked Pay" and "Razorpay confirmed the payment". This
-- means the amount actually charged can never drift from the amount saved
-- on the final order, even if a product's price changes mid-checkout.
-- Every sign-in attempt (success or failure) and every registration is
-- recorded here so the admin can audit who signed in, when and from where.
-- user_id is NULL for failed attempts against a mobile that has no account.
CREATE TABLE IF NOT EXISTS login_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  mobile     TEXT NOT NULL,
  event      TEXT NOT NULL CHECK(event IN ('register','login','failed_login','logout')),
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_user ON login_history(user_id);

CREATE TABLE IF NOT EXISTS pending_payments (
  razorpay_order_id TEXT PRIMARY KEY,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  items_json        TEXT NOT NULL,
  subtotal          REAL NOT NULL,
  delivery_fee      REAL NOT NULL,
  total             REAL NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// --- Migration for databases created before payment gateway support -------
// SQLite has no "ADD COLUMN IF NOT EXISTS", so check first. Safe to run on
// every startup - it's a no-op once the columns already exist.
const orderColumns = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
if (!orderColumns.includes('payment_status')) {
  db.exec("ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'cod'");
}
if (!orderColumns.includes('razorpay_order_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN razorpay_order_id TEXT');
}
if (!orderColumns.includes('razorpay_payment_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN razorpay_payment_id TEXT');
}

const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
if (!userColumns.includes('last_login_at')) {
  db.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT');
}
if (!userColumns.includes('login_count')) {
  db.exec('ALTER TABLE users ADD COLUMN login_count INTEGER NOT NULL DEFAULT 0');
}

module.exports = db;
