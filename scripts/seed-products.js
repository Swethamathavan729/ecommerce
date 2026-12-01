// Run with: node scripts/seed-products.js
// This now just calls the same logic the server runs automatically on
// every startup - kept as a standalone command for local dev convenience.
require('dotenv').config();
const { seedProductsIfEmpty } = require('./bootstrap');

const result = seedProductsIfEmpty();

if (!result.ran) {
  console.log(`Skipped: ${result.reason}.`);
} else {
  console.log(`Seeded ${result.count} products.`);
}
