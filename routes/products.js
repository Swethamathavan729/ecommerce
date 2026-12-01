const express = require('express');
const fs = require('fs');
const path = require('path');
const { body, validationResult } = require('express-validator');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

// Public: anyone can browse the catalog.
router.get('/', (req, res) => {
  const products = db.prepare('SELECT * FROM products ORDER BY created_at DESC').all();
  res.json({ products });
});

router.get('/:id', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  res.json({ product });
});

const productRules = [
  body('name').trim().isLength({ min: 2, max: 150 }),
  body('category').trim().isLength({ min: 2, max: 50 }),
  body('price').isFloat({ min: 0 }),
  body('mrp').optional({ nullable: true }).isFloat({ min: 0 }),
  body('weight').optional().trim().isLength({ max: 60 }),
  body('badge').optional().trim().isLength({ max: 40 }),
  body('image').optional().trim().isURL().withMessage('Image must be a valid URL.'),
  body('description').optional().trim().isLength({ max: 1000 })
];

// Everything below requires a logged-in ADMIN, re-verified against the
// database on every request by requireAuth + requireAdmin.
router.post('/', requireAuth, requireAdmin, productRules, (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

  const { name, category, price, mrp, weight, badge, image, description } = req.body;
  const id = 'prod_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);

  db.prepare(
    `INSERT INTO products (id, name, category, price, mrp, weight, rating, reviews, badge, image, description)
     VALUES (?, ?, ?, ?, ?, ?, 5.0, 0, ?, ?, ?)`
  ).run(id, name, category, price, mrp || null, weight || '', badge || '', image || '', description || '');

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  res.status(201).json({ product });
});

router.put('/:id', requireAuth, requireAdmin, productRules, (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

  const existing = db.prepare('SELECT id FROM products WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });

  const { name, category, price, mrp, weight, badge, image, description } = req.body;
  db.prepare(
    `UPDATE products SET name=?, category=?, price=?, mrp=?, weight=?, badge=?, image=?, description=? WHERE id=?`
  ).run(name, category, price, mrp || null, weight || '', badge || '', image || '', description || '', req.params.id);

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  res.json({ product });
});

router.delete('/:id', requireAuth, requireAdmin, (req, res) => {
  const result = db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Product not found.' });
  res.json({ ok: true });
});

// Wipes the catalog and reloads the store's original starter products.
// Admin only - useful for undoing a bad bulk edit or resetting a demo store.
router.post('/reset-defaults', requireAuth, requireAdmin, (req, res) => {
  let defaults;
  try {
    defaults = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'default-products.json'), 'utf8'));
  } catch (e) {
    return res.status(500).json({ error: 'Could not load the default product list.' });
  }

  const del = db.prepare('DELETE FROM products');
  const insert = db.prepare(
    `INSERT INTO products (id, name, category, price, mrp, weight, rating, reviews, badge, image, description)
     VALUES (@id, @name, @category, @price, @mrp, @weight, @rating, @reviews, @badge, @image, @desc)`
  );
  const resetTx = db.transaction(() => {
    del.run();
    for (const p of defaults) insert.run(p);
  });
  resetTx();

  res.json({ ok: true, count: defaults.length });
});

module.exports = router;
