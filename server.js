require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const { seedAdminIfConfigured, seedProductsIfEmpty } = require('./scripts/bootstrap');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const orderRoutes = require('./routes/orders');
const adminRoutes = require('./routes/admin');
const analyticsRoutes = require('./routes/analytics');
const paymentRoutes = require('./routes/payments');

// Runs on every boot, before the server starts accepting requests. Both
// functions are safe no-ops once already seeded, so this works whether
// you're starting fresh (e.g. a host with no shell access, like Render's
// free tier) or restarting a server that's already been seeded before.
seedAdminIfConfigured();
seedProductsIfEmpty();

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1); // needed on Render/Railway/behind a reverse proxy for secure cookies

app.use(
  helmet({
    contentSecurityPolicy: false // storefront loads Unsplash images cross-origin; tighten if you self-host images
  })
);
app.use(
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
    credentials: true
  })
);
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());

// --- API routes ---
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/analytics', analyticsRoutes);
app.use('/api/payments', paymentRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

// --- Static frontend ---
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- Error handler (last) ---
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our end.' });
});

app.listen(PORT, () => {
  console.log(`Anantham Supermarket server running on port ${PORT}`);
});
