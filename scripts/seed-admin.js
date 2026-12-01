// Run with: npm run seed:admin
// This now just calls the same logic the server runs automatically on
// every startup - kept as a standalone command for local dev convenience
// (e.g. to re-run it by hand without restarting the server).
require('dotenv').config();
const { seedAdminIfConfigured } = require('./bootstrap');

const result = seedAdminIfConfigured();

if (!result.ran) {
  console.error(`Could not seed admin: ${result.reason}. Check ADMIN_NAME / ADMIN_MOBILE / ADMIN_PASSWORD in your .env file.`);
  process.exit(1);
}

console.log('Done. You can now log in on the site with this mobile number and password.');
