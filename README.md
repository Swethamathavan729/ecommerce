# Anantham Supermarket — Secure E-Commerce App

## What changed from the original zip

The original project was a **static HTML/CSS/JS page with no backend**. Login
was "enter a name + your mobile number", stored in the browser's
`localStorage`, and — critically — the sign-up form had a checkbox labeled
**"Store Admin Mode"** that let *any visitor* grant themselves admin access.
Even without that checkbox, anyone could open browser dev tools and edit
`localStorage` directly to set `role: "admin"`, because nothing on a server
was ever checking who was actually allowed to be an admin.

This version fixes that at the root: **there is now a real backend
(Node.js/Express + SQLite) that owns every account, password, and role.**
The browser can never grant itself admin access — full stop.

Specifically:

- Passwords are hashed with **bcrypt** (never stored in plain text).
- Login uses a signed, **httpOnly** session cookie — JavaScript on the page
  can't read or forge it.
- **Every** admin-only action (add/edit/delete product, view all orders,
  change order status) is checked on the **server**, by re-reading the
  user's role from the database on every single request. Hiding a button in
  the UI is never treated as security — only the server's database decides.
- New accounts created through the website are **always** `customer` role.
  There is no field, hidden or otherwise, that makes an account an admin.
- The **only** way an admin account is created is:
  1. `npm run seed:admin`, run from the server's own command line using
     credentials from your private `.env` file (a website visitor cannot
     trigger this), or
  2. An *existing* admin promoting someone via the admin API
     (`PATCH /api/admin/users/:id/role`) — which itself requires the caller
     to already be an authenticated admin.
- Order totals are **recalculated server-side** from the real product
  prices in the database — a tampered request can't buy items for ₹0.
- Login/register endpoints are rate-limited to slow down brute-force
  attempts, and Helmet sets standard security headers.

## Admin features

- **Products Management** — add/edit/delete products, organized across 6
  categories (grocery, gifts, toys, fancy, bags, households — 49 starter
  products total). "Restore Defaults" wipes the catalog and reloads the
  original starter products if you ever want to reset.
- **Customer Orders** — see every order with contact info and update its
  status (Order Received → Packing → Out for Delivery → Delivered).
- **New-order notifications** — while logged in as admin, the browser polls
  the server every 20 seconds. A red badge on the Admin button shows how
  many orders are still not marked "Delivered", and a toast pops up the
  moment a brand-new order comes in — even if you're browsing the storefront
  rather than sitting in the admin dashboard. Marking an order Delivered
  drops the badge count immediately.
- **Sales Reports** tab:
  - **Monthly sales report** — pick any month, see total revenue, order
    count, average order value, day-by-day revenue, revenue by category,
    and growth vs. the previous month.
  - **Frequently purchased products** — all-time ranking by units sold.
  - **Market basket analysis** — which products tend to be bought together,
    with support/confidence/lift so you can tell a genuine pairing (lift
    above 1) from two items that are just both popular on their own. Useful
    for deciding what to bundle or place near each other.

- **Customers** tab: every registered account with contact details, address,
  registration date, last sign-in, sign-in count, number of orders and total
  spent.
- **Sign-in Log** tab: an audit trail of every registration, sign-in, failed
  attempt and sign-out (time, mobile, IP address, device), filterable by
  event type. Stored in the `login_history` table; existing databases are
  upgraded automatically on the next start.

All of the above are computed live from the real `orders`/`products` tables
on every request — nothing is cached or estimated, and none of it is
reachable by a non-admin account (see the security section above).

## Online payments (Razorpay)

Checkout now supports two payment paths:

- **Cash on Delivery** — unchanged, no setup needed.
- **Pay Online Now** — real UPI/card/netbanking payment via
  [Razorpay](https://razorpay.com). The flow:
  1. The server recomputes the cart total from the database and asks
     Razorpay to open an order for that exact amount (the client never
     controls the amount charged).
  2. The customer pays in Razorpay's own secure popup — your site never
     sees their card number or UPI PIN.
  3. Razorpay sends back a payment ID and a cryptographic signature. The
     server recomputes that signature itself using your secret key; only if
     it matches does the order get saved to the database, marked `paid`.
     A client cannot fake a "paid" order — it would need your secret key to
     produce a valid signature, which never leaves the server.

**To enable it:**
1. Create a free account at [razorpay.com](https://razorpay.com) (needs a
   PAN and bank account for live payments; **test mode needs nothing but a
   signup**).
2. Go to Settings → API Keys → generate a **Test** key pair first
   (`rzp_test_...`). Test mode lets you run the entire flow with Razorpay's
   dummy card/UPI numbers — no real money moves.
3. Put those two values in your `.env`:
   ```
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxx
   RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxxxxxx
   ```
4. Restart the server. "Pay Online Now" will now open a real Razorpay
   checkout popup.
5. When you're ready to accept real money, complete Razorpay's KYC, switch
   to your **Live** key pair, and update `.env` again.

If `RAZORPAY_KEY_ID`/`SECRET` are left blank, online payment shows a clear
"not configured" message instead of crashing — Cash on Delivery keeps
working regardless.

## Project structure

```
ecommerce-secure/
├── server.js              # Express app entrypoint
├── db.js                  # SQLite schema + connection
├── middleware/auth.js     # session cookie + requireAuth/requireAdmin
├── routes/                # auth, products, orders, admin APIs
├── scripts/
│   ├── seed-admin.js      # the ONLY script that can create an admin
│   └── seed-products.js   # loads the starting product catalog
└── public/                # the storefront (HTML/CSS/JS), served by Express
```

## Running it locally

```bash
npm install
cp .env.example .env
# edit .env: set a real JWT_SECRET and your own admin bootstrap credentials

npm start                   http://localhost:3000
```

That's it - the server seeds your admin account and the starter product
catalog automatically on first boot (from the `ADMIN_*` values in `.env`).
It only runs once; restarting the server afterward won't duplicate or reset
anything. Log in with the `ADMIN_MOBILE` / `ADMIN_PASSWORD` you put in
`.env` to reach the admin dashboard.

## Getting a shareable link (deploying)

This app needs a real Node.js host (not static site hosting like Netlify/
GitHub Pages) because it runs a server and a database file. **Render** is
the easiest free option to get from code to a live URL:

1. **Put the code on GitHub.** Create a new repository, push this project
   to it (`.env` is gitignored - never commit it).
2. **Create a free Render account** at [render.com](https://render.com) and
   sign in with GitHub.
3. **New + → Web Service**, pick your repo. Render auto-detects Node.js.
4. Set:
   - Build Command: `npm install`
   - Start Command: `npm start`
5. Under **Environment**, add these variables (same names as `.env.example`):
   `JWT_SECRET`, `JWT_EXPIRES_IN`, `ADMIN_NAME`, `ADMIN_MOBILE`,
   `ADMIN_PASSWORD`, `CORS_ORIGIN` (set this to the Render URL you're given,
   e.g. `https://anantham-supermarket.onrender.com`), `NODE_ENV=production`.
6. Click **Deploy**. Render builds it and gives you a live
   `https://<something>.onrender.com` URL - that's your shareable link.
   The admin account and product catalog seed themselves automatically on
   that first boot (no shell access needed, which matters because Render's
   free tier doesn't provide one).

**Set `ADMIN_PASSWORD` to something real and unique before deploying** —
don't leave the example value in production.

### Important limitation of the free tier for this app

Render's **free** web services don't support persistent disks - the app's
SQLite database (`data/store.db`) lives on the same disk as the code, so
**any data added after deploy (new products, customer orders, new
accounts) is wiped the next time you redeploy.** The free tier is genuinely
fine for:
- Showing your client a working, clickable link
- Testing the UI/flow

It is **not** fine once real customers start placing real orders you need
to keep. For that, either:
- Upgrade that one Render service to **Starter ($7/month)** and attach a
  small **persistent disk** (a few cents/month for a store this size) so
  `data/` survives redeploys, or
- Swap SQLite for a hosted database later (Render's own Postgres, etc.) -
  `db.js` is the only file that would need to change.

Free tier also "spins down" after 15 minutes of no traffic - the first
visitor after that sees a ~1 minute cold start before the page loads. Paid
tiers stay always-on. Render's exact pricing/limits do shift over time, so
double check [render.com/pricing](https://render.com/pricing) before you
commit to a plan.

## Deploying updates later

### A note on the database

This uses SQLite (a single file under `data/store.db`) for simplicity — it's
enough for a small store and needs no separate database server. If your host
wipes the filesystem between deploys (some free tiers do), either use a host
with a persistent disk (Render/Railway both offer this) or swap in a hosted
Postgres/MySQL later — the `db.js` file is the only place that would need to
change.

## A couple of things worth doing next (not blocking for launch)

- **HTTPS**: make sure your hosting platform terminates HTTPS (Render/Railway
  do this automatically) — the session cookie is marked `secure` in
  production, so it will only be sent over HTTPS.
- **Backups**: since order/customer data now lives in `data/store.db`, set up
  a periodic backup of that file once you have real customers.
- **Payments**: the checkout still just records "UPI" or "COD" as a label —
  if you want to accept real online payments, that needs a payment gateway
  integration (Razorpay/Stripe etc.), which is a separate piece of work from
  the login/security fix done here.
