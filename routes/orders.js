const express = require('express');
const crypto = require('crypto');
const { body, validationResult } = require('express-validator');
const db = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const VALID_STATUSES = ['Order Received', 'Packing', 'Out for Delivery', 'Delivered'];

// Create a Cash-on-Delivery order. The order is always attached to
// req.user.id from the verified session - a client can never place an
// order "as" someone else.
router.post(
  '/',
  requireAuth,
  [
    body('items').isArray({ min: 1 }).withMessage('Cart is empty.'),
    body('phone').trim().matches(/^[0-9]{10}$/).withMessage('Enter a valid 10-digit phone number.'),
    body('pincode').trim().matches(/^[0-9]{6}$/).withMessage('Enter a valid 6-digit pincode.'),
    body('address').trim().isLength({ min: 5, max: 300 }),
    body('paymentMethod').trim().equals('cod').withMessage("This endpoint is for Cash on Delivery only. Use /api/payments for online payment.")
  ],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { items, phone, pincode, address } = req.body;

    // Recompute the total server-side from the DB price of each product -
    // never trust a client-supplied price/total. This also stops someone
    // from tampering with the request to "buy" items for ₹0.
    let subtotal = 0;
    const lineItems = [];
    for (const item of items) {
      const product = db.prepare('SELECT id, name, price, weight FROM products WHERE id = ?').get(item.id);
      if (!product) return res.status(400).json({ error: `Product ${item.id} no longer exists.` });
      const qty = Math.max(1, parseInt(item.qty, 10) || 1);
      subtotal += product.price * qty;
      lineItems.push({ id: product.id, name: product.name, price: product.price, weight: product.weight, qty });
    }

    const FREE_DELIVERY_THRESHOLD = 999;
    const LOCAL_DELIVERY_FEE = 40;
    const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : LOCAL_DELIVERY_FEE;
    const total = subtotal + deliveryFee;

    const order = insertOrder({
      userId: req.user.id,
      customerName: req.user.name,
      phone,
      address,
      pincode,
      lineItems,
      subtotal,
      deliveryFee,
      total,
      paymentMethod: 'COD',
      paymentStatus: 'cod'
    });

    res.status(201).json({ order: formatOrder(order) });
  }
);

// Finalize an ONLINE order after Razorpay confirms payment. This is the
// only place an "online" order gets written to the database, and it only
// happens after the payment signature is cryptographically verified below
// - a client cannot fabricate a paid order by calling this with fake IDs,
// because it can't forge a signature it doesn't have the secret key for.
router.post(
  '/verify-payment',
  requireAuth,
  [
    body('razorpay_order_id').notEmpty(),
    body('razorpay_payment_id').notEmpty(),
    body('razorpay_signature').notEmpty(),
    body('phone').trim().matches(/^[0-9]{10}$/).withMessage('Enter a valid 10-digit phone number.'),
    body('pincode').trim().matches(/^[0-9]{6}$/).withMessage('Enter a valid 6-digit pincode.'),
    body('address').trim().isLength({ min: 5, max: 300 })
  ],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, phone, pincode, address } = req.body;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    if (!keySecret) {
      return res.status(503).json({ error: 'Online payment is not configured on this server yet.' });
    }

    // This is the actual security check: Razorpay signs
    // "orderId|paymentId" with our secret key, and only Razorpay's servers
    // know that secret. If the signature we compute here doesn't match what
    // came back from the browser, the payment claim is not trustworthy -
    // full stop, no order gets created.
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      return res.status(400).json({ error: 'Payment verification failed. If money was deducted, it will be auto-refunded by Razorpay within a few days.' });
    }

    const pending = db.prepare('SELECT * FROM pending_payments WHERE razorpay_order_id = ?').get(razorpay_order_id);
    if (!pending) {
      return res.status(400).json({ error: 'This payment session has expired or was already used. Please try again.' });
    }
    if (pending.user_id !== req.user.id) {
      return res.status(403).json({ error: 'This payment does not belong to your account.' });
    }

    const order = insertOrder({
      userId: req.user.id,
      customerName: req.user.name,
      phone,
      address,
      pincode,
      lineItems: JSON.parse(pending.items_json),
      subtotal: pending.subtotal,
      deliveryFee: pending.delivery_fee,
      total: pending.total,
      paymentMethod: 'ONLINE (Razorpay)',
      paymentStatus: 'paid',
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id
    });

    db.prepare('DELETE FROM pending_payments WHERE razorpay_order_id = ?').run(razorpay_order_id);

    res.status(201).json({ order: formatOrder(order) });
  }
);

function insertOrder({ userId, customerName, phone, address, pincode, lineItems, subtotal, deliveryFee, total, paymentMethod, paymentStatus, razorpayOrderId, razorpayPaymentId }) {
  const orderCode = 'ANM-' + Math.floor(100000 + Math.random() * 900000);

  db.prepare(
    `INSERT INTO orders (order_code, user_id, customer_name, phone, address, pincode, items_json, subtotal, delivery_fee, total, payment_method, payment_status, razorpay_order_id, razorpay_payment_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Order Received')`
  ).run(
    orderCode,
    userId,
    customerName,
    phone,
    address,
    pincode,
    JSON.stringify(lineItems),
    subtotal,
    deliveryFee,
    total,
    paymentMethod,
    paymentStatus,
    razorpayOrderId || null,
    razorpayPaymentId || null
  );

  return db.prepare('SELECT * FROM orders WHERE order_code = ?').get(orderCode);
}

// A logged-in customer can only ever see their own orders.
router.get('/mine', requireAuth, (req, res) => {
  const orders = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.user.id);
  res.json({ orders: orders.map(formatOrder) });
});

// Lightweight polling endpoint for the admin "new order" notification badge.
// Returns just counts and the newest order id, so the browser can poll this
// every few seconds without pulling the full order list each time.
router.get('/notifications/summary', requireAuth, requireAdmin, (req, res) => {
  const pending = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status != 'Delivered'").get().c;
  const latest = db.prepare('SELECT id, order_code, total, created_at FROM orders ORDER BY id DESC LIMIT 1').get();
  res.json({
    pendingCount: pending,
    latestOrderId: latest ? latest.id : 0,
    latestOrderCode: latest ? latest.order_code : null,
    latestOrderTotal: latest ? latest.total : null
  });
});

// Admin only: every order, from every customer.
router.get('/', requireAuth, requireAdmin, (req, res) => {
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
  res.json({ orders: orders.map(formatOrder) });
});

// Admin only: update order status.
router.patch('/:id/status', requireAuth, requireAdmin, (req, res) => {
  const { status } = req.body;
  if (!VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: 'Invalid status value.' });
  }
  const result = db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Order not found.' });
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  res.json({ order: formatOrder(order) });
});

function formatOrder(row) {
  return {
    id: row.id,
    orderCode: row.order_code,
    customer: row.customer_name,
    phone: row.phone,
    address: row.address,
    pincode: row.pincode,
    items: JSON.parse(row.items_json),
    subtotal: row.subtotal,
    deliveryFee: row.delivery_fee,
    total: row.total,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    status: row.status,
    createdAt: row.created_at
  };
}

module.exports = router;
