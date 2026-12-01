const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../db');

// Creates/updates the one admin account from ADMIN_NAME/ADMIN_MOBILE/
// ADMIN_PASSWORD env vars. Safe to call on every boot - it's the same
// upsert every time, so it never creates duplicates and never runs unless
// those three env vars are actually set (so a normal restart with no admin
// env vars configured just skips this quietly).
function seedAdminIfConfigured() {
  const name = process.env.ADMIN_NAME;
  const mobile = process.env.ADMIN_MOBILE;
  const password = process.env.ADMIN_PASSWORD;

  if (!name || !mobile || !password) {
    return { ran: false, reason: 'ADMIN_NAME/ADMIN_MOBILE/ADMIN_PASSWORD not set' };
  }
  if (!/^[0-9]{10}$/.test(mobile)) {
    console.warn('[bootstrap] ADMIN_MOBILE must be exactly 10 digits - skipping admin seed.');
    return { ran: false, reason: 'invalid ADMIN_MOBILE' };
  }
  if (password.length < 8) {
    console.warn('[bootstrap] ADMIN_PASSWORD must be at least 8 characters - skipping admin seed.');
    return { ran: false, reason: 'weak ADMIN_PASSWORD' };
  }

  const passwordHash = bcrypt.hashSync(password, 12);
  const existing = db.prepare('SELECT id FROM users WHERE mobile = ?').get(mobile);

  if (existing) {
    db.prepare('UPDATE users SET name = ?, password_hash = ?, role = ? WHERE id = ?')
      .run(name, passwordHash, 'admin', existing.id);
    console.log(`[bootstrap] Admin account for ${mobile} is up to date.`);
  } else {
    db.prepare('INSERT INTO users (name, mobile, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(name, mobile, passwordHash, 'admin');
    console.log(`[bootstrap] Created admin account for ${mobile}.`);
  }

  return { ran: true };
}

// Loads the starter product catalog, but ONLY if the products table is
// currently empty - never overwrites products an admin has since added,
// edited, or deleted.
function seedProductsIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (count > 0) {
    return { ran: false, reason: `products table already has ${count} rows` };
  }

  const defaultsPath = path.join(__dirname, 'default-products.json');
  if (!fs.existsSync(defaultsPath)) {
    console.warn('[bootstrap] default-products.json not found - skipping product seed.');
    return { ran: false, reason: 'default-products.json missing' };
  }

  const products = JSON.parse(fs.readFileSync(defaultsPath, 'utf8'));
  const insert = db.prepare(
    `INSERT INTO products (id, name, category, price, mrp, weight, rating, reviews, badge, image, description)
     VALUES (@id, @name, @category, @price, @mrp, @weight, @rating, @reviews, @badge, @image, @desc)`
  );
  const insertMany = db.transaction(rows => {
    for (const row of rows) insert.run(row);
  });
  insertMany(products);

  console.log(`[bootstrap] Seeded ${products.length} starter products.`);
  return { ran: true, count: products.length };
}

module.exports = { seedAdminIfConfigured, seedProductsIfEmpty };
