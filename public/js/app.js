/**
 * ANANTHAM SUPERMARKET (Asm) - E-COMMERCE JAVASCRIPT
 * Talks to the backend API for auth, products and orders. Nothing about a
 * user's role is ever decided in this file - the server is the only source
 * of truth for who is (and isn't) an admin.
 */

const API_BASE = '/api';

// --- Small fetch helper: sends cookies, parses JSON, throws readable errors
async function apiFetch(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json() : null;
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}

// Client-side scratch state. `cart` is fine in localStorage - it's just a
// convenience so a half-filled basket survives a page refresh; it carries
// no authority (the server re-checks every product's real price at
// checkout, so tampering with this in devtools does not affect the order).
let products = [];
let cart = JSON.parse(localStorage.getItem('asm_cart')) || [];
let currentUser = null;
let activeCategory = 'all';
let searchQuery = '';
let editingProductId = null;
let authMode = 'login'; // 'login' | 'register'
let notifyPollTimer = null;
let lastSeenOrderId = null; // null = not yet initialized (first poll shouldn't toast)

// Store Configuration
const STORE_WHATSAPP = '919876543210';
const FREE_DELIVERY_THRESHOLD = 999;
const LOCAL_DELIVERY_FEE = 40;

// Initialize
document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  initDealCountdown();
  updateCartUI();

  await Promise.all([loadProducts(), loadCurrentUser()]);

  renderProducts();
  renderDeals();
  updateAuthUI();

  if (currentUser && currentUser.role === 'admin') {
    startAdminNotificationPolling();
  }

  // ASK LOGIN FIRST: If user is not logged in, prompt login modal immediately!
  if (!currentUser) {
    setTimeout(() => {
      setAuthMode('login');
      openAuthModal();
      showToast('👋 Please sign in to shop & get local delivery offers!');
    }, 600);
  }
});

async function loadProducts() {
  try {
    const data = await apiFetch('/products');
    // Map backend `description` field to the `desc` field the UI uses.
    products = data.products.map(p => ({ ...p, desc: p.description }));
  } catch (err) {
    showToast('Could not load products. Please refresh the page.');
    products = [];
  }
}

async function loadCurrentUser() {
  try {
    const data = await apiFetch('/auth/me');
    currentUser = data.user;
  } catch (err) {
    currentUser = null;
  }
}

// Setup DOM Listeners
function setupEventListeners() {
  // Cart Drawer
  const cartBtn = document.getElementById('btnCartOpen');
  const cartCloseBtn = document.getElementById('btnCartClose');
  const cartBackdrop = document.getElementById('cartBackdrop');

  if (cartBtn) cartBtn.addEventListener('click', openCartDrawer);
  if (cartCloseBtn) cartCloseBtn.addEventListener('click', closeCartDrawer);
  if (cartBackdrop) cartBackdrop.addEventListener('click', closeCartDrawer);

  // Search input
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderProducts();
    });
  }

  // Category filter tabs
  const filterPills = document.querySelectorAll('.filter-pill');
  filterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      filterPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      activeCategory = pill.getAttribute('data-cat');
      renderProducts();
    });
  });

  // Category Subnav buttons
  const subnavBtns = document.querySelectorAll('.subnav-btn');
  subnavBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-cat');
      if (cat) {
        subnavBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeCategory = cat;
        filterPills.forEach(p => {
          if (p.getAttribute('data-cat') === cat) p.classList.add('active');
          else p.classList.remove('active');
        });
        renderProducts();
        document.getElementById('productsSection').scrollIntoView({ behavior: 'smooth' });
      }
    });
  });

  // Local Pincode Check
  const btnCheckPincode = document.getElementById('btnCheckPincode');
  const pincodeInput = document.getElementById('pincodeInput');
  if (btnCheckPincode && pincodeInput) {
    btnCheckPincode.addEventListener('click', () => {
      checkPincode(pincodeInput.value.trim());
    });
  }

  // Checkout Modal
  const btnCheckout = document.getElementById('btnCheckout');
  const btnCloseCheckout = document.getElementById('btnCloseCheckout');
  const checkoutBackdrop = document.getElementById('checkoutBackdrop');
  const checkoutForm = document.getElementById('checkoutForm');

  if (btnCheckout) {
    btnCheckout.addEventListener('click', () => {
      if (!currentUser) {
        closeCartDrawer();
        setAuthMode('login');
        openAuthModal();
        showToast('Please login first to proceed to checkout!');
        return;
      }
      if (cart.length === 0) {
        showToast('Your cart is empty!');
        return;
      }
      closeCartDrawer();
      openCheckoutModal();
    });
  }

  if (btnCloseCheckout) btnCloseCheckout.addEventListener('click', closeCheckoutModal);
  if (checkoutBackdrop) {
    checkoutBackdrop.addEventListener('click', (e) => {
      if (e.target === checkoutBackdrop) closeCheckoutModal();
    });
  }

  // Payment Option selection (UPI vs COD)
  const paymentOptions = document.querySelectorAll('.payment-option-card');
  const upiDetailsBox = document.getElementById('upiDetailsBox');

  paymentOptions.forEach(card => {
    card.addEventListener('click', () => {
      paymentOptions.forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      const method = card.getAttribute('data-method');
      if (upiDetailsBox) {
        upiDetailsBox.style.display = (method === 'upi') ? 'block' : 'none';
      }
    });
  });

  // Checkout Form Submission
  if (checkoutForm) {
    checkoutForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleOrderSubmission();
    });
  }

  // WhatsApp Order
  const btnWhatsAppOrder = document.getElementById('btnWhatsAppOrder');
  if (btnWhatsAppOrder) {
    btnWhatsAppOrder.addEventListener('click', orderViaWhatsApp);
  }

  // Auth Modals
  const btnAuthOpen = document.getElementById('btnAuthOpen');
  const btnCloseAuth = document.getElementById('btnCloseAuth');
  const authBackdrop = document.getElementById('authBackdrop');
  const loginForm = document.getElementById('loginForm');
  const authToggleLink = document.getElementById('authToggleLink');
  const btnLogout = document.getElementById('btnLogout');

  if (btnAuthOpen) {
    btnAuthOpen.addEventListener('click', () => {
      if (currentUser) return; // button becomes a profile chip when logged in; logout lives in admin/profile area
      setAuthMode('login');
      openAuthModal();
    });
  }
  if (btnCloseAuth) btnCloseAuth.addEventListener('click', closeAuthModal);
  if (authBackdrop) {
    authBackdrop.addEventListener('click', (e) => {
      if (e.target === authBackdrop) closeAuthModal();
    });
  }
  if (authToggleLink) {
    authToggleLink.addEventListener('click', (e) => {
      e.preventDefault();
      setAuthMode(authMode === 'login' ? 'register' : 'login');
    });
  }
  if (btnLogout) btnLogout.addEventListener('click', handleLogout);

  if (loginForm) {
    loginForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleAuthSubmit();
    });
  }

  // Admin Dashboard Modal
  const btnAdminPortal = document.getElementById('btnAdminPortal');
  const btnCloseAdmin = document.getElementById('btnCloseAdmin');
  const adminBackdrop = document.getElementById('adminBackdrop');

  if (btnAdminPortal) btnAdminPortal.addEventListener('click', openAdminModal);
  if (btnCloseAdmin) btnCloseAdmin.addEventListener('click', closeAdminModal);
  if (adminBackdrop) {
    adminBackdrop.addEventListener('click', (e) => {
      if (e.target === adminBackdrop) closeAdminModal();
    });
  }

  // Product Add/Edit Modal
  const btnOpenAddProduct = document.getElementById('btnOpenAddProduct');
  const btnCloseProductEdit = document.getElementById('btnCloseProductEdit');
  const productEditBackdrop = document.getElementById('productEditBackdrop');
  const productForm = document.getElementById('productForm');

  if (btnOpenAddProduct) {
    btnOpenAddProduct.addEventListener('click', () => {
      openProductEditModal(null);
    });
  }
  if (btnCloseProductEdit) btnCloseProductEdit.addEventListener('click', closeProductEditModal);
  if (productEditBackdrop) {
    productEditBackdrop.addEventListener('click', (e) => {
      if (e.target === productEditBackdrop) closeProductEditModal();
    });
  }
  if (productForm) {
    productForm.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSaveProduct();
    });
  }

  // Admin Tab Switching
  const adminTabBtns = document.querySelectorAll('.admin-tab-btn');
  adminTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      adminTabBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tabId = btn.getAttribute('data-tab');
      document.querySelectorAll('.admin-tab-content').forEach(c => c.style.display = 'none');
      const activeContent = document.getElementById(tabId);
      if (activeContent) activeContent.style.display = 'block';

      if (tabId === 'tabAdminReports') {
        loadSalesReport();
      }
      if (tabId === 'tabAdminCustomers') loadAdminCustomers();
      if (tabId === 'tabAdminLogins') loadAdminLoginHistory();
    });
  });

  const loginFilter = document.getElementById('loginEventFilter');
  if (loginFilter) loginFilter.addEventListener('change', loadAdminLoginHistory);

  // Sales Reports tab
  const btnLoadReport = document.getElementById('btnLoadReport');
  if (btnLoadReport) btnLoadReport.addEventListener('click', loadSalesReport);
}

// Render Products Grid with REALISTIC IMAGES
function renderProducts() {
  const grid = document.getElementById('productsGrid');
  if (!grid) return;

  const filtered = products.filter(p => {
    const matchesCat = (activeCategory === 'all' || p.category === activeCategory);
    const matchesSearch = !searchQuery ||
      p.name.toLowerCase().includes(searchQuery) ||
      (p.desc || '').toLowerCase().includes(searchQuery) ||
      p.category.toLowerCase().includes(searchQuery);
    return matchesCat && matchesSearch;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 3rem 1rem; color: #64748b;">
        <span style="font-size: 3rem; display: block; margin-bottom: 0.5rem;">🔍</span>
        <h3>No products found</h3>
        <p>Try searching for a different keyword or category.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered.map(p => {
    const imgUrl = p.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80';
    return `
      <div class="product-card" data-id="${p.id}">
        <div class="product-badge-wrap">
          ${p.badge ? `<span class="product-discount-badge">${p.badge}</span>` : ''}
          <span class="product-category-tag">${p.category}</span>
        </div>
        <div class="product-img-wrapper">
          <img src="${imgUrl}" alt="${p.name}" class="product-realistic-img" loading="lazy">
        </div>
        <div class="product-body">
          <div class="product-rating">
            ★ ★ ★ ★ ★ <span>(${p.rating || '4.8'} · ${p.reviews || '50'})</span>
          </div>
          <h4 class="product-title">${p.name}</h4>
          <p class="product-desc">${p.desc || ''}</p>
          <div class="product-weight">${p.weight || 'Standard'}</div>
          <div class="product-footer">
            <div class="price-group">
              <span class="product-price">₹${p.price}</span>
              ${p.mrp ? `<span class="product-mrp">₹${p.mrp}</span>` : ''}
            </div>
            <button class="btn-add-cart" onclick="addToCart('${p.id}')">
              <span>+ Add</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Cart Logic with Login Check Gate
function addToCart(productId) {
  if (!currentUser) {
    setAuthMode('login');
    openAuthModal();
    showToast('⚠️ Please login first to add items to your basket!');
    return;
  }

  const product = products.find(p => p.id === productId);
  if (!product) return;

  const existing = cart.find(item => item.id === productId);
  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({
      id: product.id,
      name: product.name,
      price: product.price,
      image: product.image,
      weight: product.weight || '',
      qty: 1
    });
  }

  saveCart();
  updateCartUI();
  showToast(`Added "${product.name}" to basket! 🛒`);
}

function updateQty(productId, delta) {
  const item = cart.find(i => i.id === productId);
  if (!item) return;

  item.qty += delta;
  if (item.qty <= 0) {
    cart = cart.filter(i => i.id !== productId);
  }

  saveCart();
  updateCartUI();
}

function removeFromCart(productId) {
  cart = cart.filter(i => i.id !== productId);
  saveCart();
  updateCartUI();
  showToast('Item removed from basket');
}

function saveCart() {
  localStorage.setItem('asm_cart', JSON.stringify(cart));
}

function updateCartUI() {
  const totalCount = cart.reduce((sum, item) => sum + item.qty, 0);
  const subtotal = cart.reduce((sum, item) => sum + (item.price * item.qty), 0);
  const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD || subtotal === 0 ? 0 : LOCAL_DELIVERY_FEE;
  const grandTotal = subtotal + deliveryFee;

  const counterBadges = document.querySelectorAll('.cart-counter');
  counterBadges.forEach(b => b.textContent = totalCount);

  const cartBody = document.getElementById('cartDrawerBody');
  const cartSubtotalEl = document.getElementById('cartSubtotal');
  const cartDeliveryEl = document.getElementById('cartDelivery');
  const cartTotalEl = document.getElementById('cartTotal');
  const freeShippingBar = document.getElementById('freeShippingBar');

  if (cartSubtotalEl) cartSubtotalEl.textContent = `₹${subtotal}`;
  if (cartDeliveryEl) cartDeliveryEl.textContent = deliveryFee === 0 ? 'FREE' : `₹${deliveryFee}`;
  if (cartTotalEl) cartTotalEl.textContent = `₹${grandTotal}`;

  if (freeShippingBar) {
    if (subtotal >= FREE_DELIVERY_THRESHOLD) {
      freeShippingBar.innerHTML = `<span style="color: #dc2626; font-weight:800;">🎉 You unlocked FREE Local Delivery!</span>`;
    } else {
      const remaining = FREE_DELIVERY_THRESHOLD - subtotal;
      freeShippingBar.innerHTML = `Add <strong>₹${remaining}</strong> more for <strong>FREE Local Delivery</strong>`;
    }
  }

  if (!cartBody) return;

  if (cart.length === 0) {
    cartBody.innerHTML = `
      <div class="cart-empty-state">
        <span>🛒</span>
        <h4 style="color:#dc2626;">Your basket is empty</h4>
        <p>Browse fresh groceries, gifts, fancy items & households to fill it up!</p>
      </div>
    `;
  } else {
    cartBody.innerHTML = `
      <div class="cart-items-list">
        ${cart.map(item => `
          <div class="cart-item">
            <div class="cart-item-visual">
              <img src="${item.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80'}" alt="${item.name}">
            </div>
            <div class="cart-item-details">
              <div class="cart-item-title">${item.name}</div>
              <div class="cart-item-price">₹${item.price} <span style="color:#64748b; font-size:0.75rem;">(${item.weight})</span></div>
            </div>
            <div class="cart-qty-ctrl">
              <button class="btn-qty" onclick="updateQty('${item.id}', -1)">-</button>
              <span class="cart-qty-val">${item.qty}</span>
              <button class="btn-qty" onclick="updateQty('${item.id}', 1)">+</button>
            </div>
            <button class="btn-remove-item" onclick="removeFromCart('${item.id}')" title="Remove">✕</button>
          </div>
        `).join('')}
      </div>
    `;
  }
}

// Cart Drawer open/close
function openCartDrawer() {
  document.getElementById('cartDrawer').classList.add('active');
  document.getElementById('cartBackdrop').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeCartDrawer() {
  document.getElementById('cartDrawer').classList.remove('active');
  document.getElementById('cartBackdrop').classList.remove('active');
  document.body.style.overflow = 'auto';
}

// Checkout Modal
function openCheckoutModal() {
  const subtotal = cart.reduce((sum, item) => sum + (item.price * item.qty), 0);
  const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : LOCAL_DELIVERY_FEE;
  const grandTotal = subtotal + deliveryFee;

  const orderSummaryEl = document.getElementById('checkoutOrderTotal');
  if (orderSummaryEl) orderSummaryEl.textContent = `₹${grandTotal}`;

  // Pre-fill if user logged in
  if (currentUser) {
    const custName = document.getElementById('custName');
    const custPhone = document.getElementById('custPhone');
    if (custName && currentUser.name) custName.value = currentUser.name;
    if (custPhone && currentUser.mobile) custPhone.value = currentUser.mobile;
  }

  document.getElementById('checkoutBackdrop').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeCheckoutModal() {
  document.getElementById('checkoutBackdrop').classList.remove('active');
  document.body.style.overflow = 'auto';
}

// Order Submission - the server recomputes prices/totals from its own
// product records, so nothing here is trusted for the actual charge amount.
async function handleOrderSubmission() {
  const name = document.getElementById('custName').value.trim();
  const phone = document.getElementById('custPhone').value.trim();
  const pincode = document.getElementById('custPincode').value.trim();
  const address = document.getElementById('custAddress').value.trim();

  const selectedPayment = document.querySelector('.payment-option-card.selected');
  const paymentMethod = selectedPayment ? selectedPayment.getAttribute('data-method') : 'cod';

  if (!name || !phone || !pincode || !address) {
    showToast('Please fill all required delivery details.');
    return;
  }

  if (paymentMethod === 'cod') {
    await placeCodOrder({ name, phone, pincode, address });
  } else {
    await startOnlinePayment({ name, phone, pincode, address });
  }
}

async function placeCodOrder({ name, phone, pincode, address }) {
  try {
    const data = await apiFetch('/orders', {
      method: 'POST',
      body: JSON.stringify({
        items: cart.map(i => ({ id: i.id, qty: i.qty })),
        phone,
        pincode,
        address,
        paymentMethod: 'cod'
      })
    });
    finishOrderSuccess(data.order, name, phone, address, pincode);
  } catch (err) {
    showToast(err.message || 'Could not place order. Please try again.');
  }
}

// Online payment flow:
// 1. Ask our server to create a Razorpay order for the server-computed total.
// 2. Open Razorpay's secure checkout popup (customer never enters card/UPI
//    details on our site - Razorpay handles that entirely in its own modal).
// 3. On success, send the payment proof to our server, which verifies the
//    cryptographic signature before the order is saved anywhere.
async function startOnlinePayment({ name, phone, pincode, address }) {
  const placeOrderBtn = document.getElementById('btnPlaceOrder');
  if (typeof Razorpay === 'undefined') {
    showToast('Payment module failed to load. Check your internet connection and try again.');
    return;
  }

  if (placeOrderBtn) {
    placeOrderBtn.disabled = true;
    placeOrderBtn.textContent = 'Starting secure payment...';
  }

  let paymentSession;
  try {
    paymentSession = await apiFetch('/payments/create-order', {
      method: 'POST',
      body: JSON.stringify({ items: cart.map(i => ({ id: i.id, qty: i.qty })) })
    });
  } catch (err) {
    showToast(err.message || 'Could not start payment. Please try again.');
    if (placeOrderBtn) {
      placeOrderBtn.disabled = false;
      placeOrderBtn.textContent = 'Confirm & Place Order ➔';
    }
    return;
  }

  const rzp = new Razorpay({
    key: paymentSession.keyId,
    amount: paymentSession.amount,
    currency: paymentSession.currency,
    order_id: paymentSession.razorpayOrderId,
    name: 'Anantham Supermarket',
    description: 'Order payment',
    prefill: { name, contact: phone },
    theme: { color: '#dc2626' },
    handler: async function (response) {
      // Razorpay confirmed payment client-side - now get our server to
      // verify it cryptographically before treating the order as real.
      try {
        const data = await apiFetch('/orders/verify-payment', {
          method: 'POST',
          body: JSON.stringify({
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
            phone,
            pincode,
            address
          })
        });
        finishOrderSuccess(data.order, name, phone, address, pincode);
      } catch (err) {
        showToast(err.message || 'Payment succeeded but we could not confirm your order. Please contact us with your payment ID: ' + response.razorpay_payment_id);
      } finally {
        if (placeOrderBtn) {
          placeOrderBtn.disabled = false;
          placeOrderBtn.textContent = 'Confirm & Place Order ➔';
        }
      }
    },
    modal: {
      ondismiss: function () {
        showToast('Payment cancelled - your cart is still saved.');
        if (placeOrderBtn) {
          placeOrderBtn.disabled = false;
          placeOrderBtn.textContent = 'Confirm & Place Order ➔';
        }
      }
    }
  });

  rzp.on('payment.failed', function (response) {
    showToast('Payment failed: ' + (response.error && response.error.description ? response.error.description : 'please try again.'));
    if (placeOrderBtn) {
      placeOrderBtn.disabled = false;
      placeOrderBtn.textContent = 'Confirm & Place Order ➔';
    }
  });

  if (placeOrderBtn) placeOrderBtn.textContent = 'Confirm & Place Order ➔';
  rzp.open();
}

function finishOrderSuccess(order, name, phone, address, pincode) {
  cart = [];
  saveCart();
  updateCartUI();
  closeCheckoutModal();

  alert(`🎉 Order Placed Successfully at Anantham Supermarket!\n\nOrder ID: ${order.orderCode}\nCustomer: ${name} (${phone})\nDelivery Address: ${address}, Pincode: ${pincode}\nPayment Mode: ${order.paymentMethod}${order.paymentStatus === 'paid' ? ' (Paid ✅)' : ''}\nTotal Amount: ₹${order.total}\n\nOur delivery partner is packing your items! Thank you for shopping with us.`);
  showToast('Order confirmed! Tracking in Admin & Store system.');
}

// WhatsApp Direct Order Generator
function orderViaWhatsApp() {
  if (cart.length === 0) {
    showToast('Cart is empty. Add items first!');
    return;
  }

  const subtotal = cart.reduce((sum, item) => sum + (item.price * item.qty), 0);
  const deliveryFee = subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : LOCAL_DELIVERY_FEE;
  const grandTotal = subtotal + deliveryFee;

  let message = `🛒 *New Order - Anantham Supermarket (Asm)*\n\n`;
  message += `*Ordered Items:*\n`;
  cart.forEach((item, index) => {
    message += `${index + 1}. ${item.name} (${item.weight}) x ${item.qty} = ₹${item.price * item.qty}\n`;
  });

  message += `\n*Subtotal:* ₹${subtotal}\n`;
  message += `*Delivery:* ${deliveryFee === 0 ? 'FREE' : '₹' + deliveryFee}\n`;
  message += `*Total Amount:* ₹${grandTotal}\n\n`;
  message += `📍 *Delivery Request:* Local Neighborhood Delivery\n`;
  message += `Please confirm my order and dispatch timeline!`;

  const waUrl = `https://wa.me/${STORE_WHATSAPP}?text=${encodeURIComponent(message)}`;
  window.open(waUrl, '_blank');
}

// Local Pincode Checker
function checkPincode(pincode) {
  const resultEl = document.getElementById('pincodeResult');
  if (!pincode || pincode.length !== 6 || isNaN(pincode)) {
    if (resultEl) {
      resultEl.innerHTML = `<span style="color: #dc2626; font-size:0.85rem; font-weight:700;">⚠️ Please enter a valid 6-digit postal code.</span>`;
    }
    return;
  }

  const isKumbakonamArea = pincode.startsWith('612');
  if (resultEl) {
    resultEl.innerHTML = `
      <span style="color: #dc2626; font-size:0.85rem; font-weight:800;">
        ⚡ Instant Local Delivery Available! ${isKumbakonamArea ? 'Fast 30-45 mins delivery in Nachiyar Koil & Kumbakonam zone' : 'Delivered within 1-2 hours'} at ${pincode}.
      </span>
    `;
    showToast(`Delivery available at pincode ${pincode}! 🚚`);
  }
}


// Limited Time Mega Deals: the products with the biggest real discount
// (MRP vs selling price), pulled live from the catalog.
function renderDeals() {
  const grid = document.getElementById('flashDealGrid');
  if (!grid) return;

  const deals = products
    .filter(p => p.mrp && Number(p.mrp) > Number(p.price))
    .map(p => ({ ...p, pct: Math.round((1 - Number(p.price) / Number(p.mrp)) * 100) }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 6);

  if (deals.length === 0) {
    grid.innerHTML = '<div class="flash-empty">New deals are on the way - check back soon!</div>';
    return;
  }

  grid.innerHTML = deals.map(p => {
    const imgUrl = p.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80';
    return `
      <div class="flash-card">
        <span class="flash-off">${p.pct}% OFF</span>
        <img class="flash-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.name)}" loading="lazy">
        <div class="flash-body">
          <h4 class="flash-name">${escapeHtml(p.name)}</h4>
          <div class="flash-prices">
            <span class="flash-price">₹${p.price}</span>
            <span class="flash-mrp">₹${p.mrp}</span>
          </div>
          <button class="flash-add" onclick="addToCart('${p.id}')">+ Add to basket</button>
        </div>
      </div>
    `;
  }).join('');
}

// Deal Countdown
function initDealCountdown() {
  const hoursEl = document.getElementById('cdHours');
  const minsEl = document.getElementById('cdMins');
  const secsEl = document.getElementById('cdSecs');

  if (!hoursEl || !minsEl || !secsEl) return;

  let target = new Date();
  target.setHours(23, 59, 59, 999);

  function updateTimer() {
    const now = new Date();
    const diff = target - now;

    if (diff <= 0) {
      target = new Date();
      target.setHours(23, 59, 59, 999);
      return;
    }

    const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
    const mins = Math.floor((diff / 1000 / 60) % 60);
    const secs = Math.floor((diff / 1000) % 60);

    hoursEl.textContent = String(hours).padStart(2, '0');
    minsEl.textContent = String(mins).padStart(2, '0');
    secsEl.textContent = String(secs).padStart(2, '0');
  }

  updateTimer();
  setInterval(updateTimer, 1000);
}

// ==========================================================================
// AUTHENTICATION & LOGIN SYSTEM
// There is deliberately NO "become admin" control anywhere in this file.
// The account that logs in is whatever role the server's database says it
// is - the client only ever reflects that back, never sets it.
// ==========================================================================
function openAuthModal() {
  document.getElementById('authBackdrop').classList.add('active');
  document.body.style.overflow = 'hidden';
}

function closeAuthModal() {
  document.getElementById('authBackdrop').classList.remove('active');
  document.body.style.overflow = 'auto';
}

function setAuthMode(mode) {
  authMode = mode;
  const title = document.getElementById('authModalTitle');
  const nameGroup = document.getElementById('authNameGroup');
  const addressGroup = document.getElementById('authAddressGroup');
  const submitBtn = document.getElementById('authSubmitBtn');
  const toggleLink = document.getElementById('authToggleLink');
  const toggleText = document.getElementById('authToggleText');

  if (mode === 'register') {
    if (title) title.textContent = 'Create Your Account';
    if (nameGroup) nameGroup.style.display = 'block';
    if (addressGroup) addressGroup.style.display = 'block';
    if (submitBtn) submitBtn.textContent = 'Create Account ➔';
    if (toggleText) toggleText.textContent = 'Already have an account?';
    if (toggleLink) toggleLink.textContent = 'Log in';
    document.getElementById('authName').required = true;
  } else {
    if (title) title.textContent = 'Account Login';
    if (nameGroup) nameGroup.style.display = 'none';
    if (addressGroup) addressGroup.style.display = 'none';
    if (submitBtn) submitBtn.textContent = 'Log In ➔';
    if (toggleText) toggleText.textContent = 'New to Anantham Supermarket?';
    if (toggleLink) toggleLink.textContent = 'Create an account';
    document.getElementById('authName').required = false;
  }
}

async function handleAuthSubmit() {
  const mobile = document.getElementById('authMobile').value.trim();
  const password = document.getElementById('authPassword').value;

  const mobileRegex = /^[0-9]{10}$/;
  if (!mobileRegex.test(mobile)) {
    showToast('Please enter a valid 10-digit mobile number.');
    return;
  }
  if (!password || password.length < 8) {
    showToast('Password must be at least 8 characters.');
    return;
  }

  try {
    let data;
    if (authMode === 'register') {
      const name = document.getElementById('authName').value.trim();
      const address = document.getElementById('authAddress') ? document.getElementById('authAddress').value.trim() : '';
      if (!name) {
        showToast('Please enter your name.');
        return;
      }
      data = await apiFetch('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, mobile, password, address })
      });
    } else {
      data = await apiFetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ mobile, password })
      });
    }

    currentUser = data.user;
    updateAuthUI();
    closeAuthModal();
    document.getElementById('loginForm').reset();

    // Auto-fill checkout fields
    const custName = document.getElementById('custName');
    const custPhone = document.getElementById('custPhone');
    const custAddress = document.getElementById('custAddress');
    if (custName) custName.value = currentUser.name;
    if (custPhone) custPhone.value = currentUser.mobile;
    if (custAddress && currentUser.address) custAddress.value = currentUser.address;

    showToast(`Welcome, ${currentUser.name}! 🎉`);

    if (currentUser.role === 'admin') {
      startAdminNotificationPolling();
      setTimeout(() => openAdminModal(), 400);
    }
  } catch (err) {
    showToast(err.message || 'Something went wrong. Please try again.');
  }
}

async function handleLogout() {
  try {
    await apiFetch('/auth/logout', { method: 'POST' });
  } catch (err) {
    // even if the request fails, drop the local user state
  }
  currentUser = null;
  stopAdminNotificationPolling();
  updateAuthUI();
  closeAdminModal();
  showToast('Logged out successfully');
  setTimeout(() => {
    setAuthMode('login');
    openAuthModal();
  }, 500);
}

function updateAuthUI() {
  const authBtn = document.getElementById('btnAuthOpen');
  const adminBtn = document.getElementById('btnAdminPortal');
  const logoutBtn = document.getElementById('btnLogout');

  if (!authBtn) return;

  if (currentUser) {
    if (currentUser.role === 'admin') {
      authBtn.innerHTML = `<span>👤</span> <span>${currentUser.name}</span>`;
      if (adminBtn) adminBtn.style.display = 'inline-flex';
    } else {
      authBtn.innerHTML = `<span>👤</span> <span>Hi, ${currentUser.name}</span>`;
      if (adminBtn) adminBtn.style.display = 'none';
    }
    if (logoutBtn) logoutBtn.style.display = 'inline-flex';
  } else {
    authBtn.innerHTML = `<span>👤</span> <span>Login</span>`;
    if (adminBtn) adminBtn.style.display = 'none';
    if (logoutBtn) logoutBtn.style.display = 'none';
    updateAdminNotifyBadge(0);
  }
}

// ==========================================================================
// ADMIN PORTAL & PRODUCT MANAGEMENT
// Every call below hits an admin-only API route. Even if someone forces
// this modal open in devtools, the server rejects every request unless the
// logged-in session's DATABASE role is 'admin'.
// ==========================================================================
async function openAdminModal() {
  if (!currentUser || currentUser.role !== 'admin') {
    showToast('Admin access required.');
    return;
  }
  document.getElementById('adminBackdrop').classList.add('active');
  document.body.style.overflow = 'hidden';
  await Promise.all([renderAdminProductsTable(), renderAdminOrdersList()]);
}

function closeAdminModal() {
  document.getElementById('adminBackdrop').classList.remove('active');
  document.body.style.overflow = 'auto';
}

function updateAdminStats(orders) {
  const totalRev = orders.reduce((sum, o) => sum + (o.total || 0), 0);
  const statRev = document.getElementById('adminStatRevenue');
  const statOrders = document.getElementById('adminStatOrders');
  const statProducts = document.getElementById('adminStatProducts');

  if (statRev) statRev.textContent = `₹${totalRev}`;
  if (statOrders) statOrders.textContent = orders.length;
  if (statProducts) statProducts.textContent = products.length;
}

async function renderAdminProductsTable() {
  const tableBody = document.getElementById('adminProductsTableBody');
  if (!tableBody) return;

  await loadProducts(); // admin panel should always show fresh data

  tableBody.innerHTML = products.map((p, idx) => {
    return `
      <tr>
        <td><strong>#${idx + 1}</strong></td>
        <td>
          <div style="display:flex; align-items:center; gap:0.65rem;">
            <img src="${p.image || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80'}" style="width:42px; height:42px; object-fit:cover; border-radius:6px; border:1px solid #e2e8f0;">
            <div>
              <strong>${p.name}</strong>
              <div style="font-size:0.75rem; color:#64748b;">${p.weight || ''}</div>
            </div>
          </div>
        </td>
        <td><span class="product-category-tag">${p.category}</span></td>
        <td><strong style="color:#dc2626;">₹${p.price}</strong> <span style="text-decoration:line-through; font-size:0.75rem; color:#94a3b8;">₹${p.mrp || ''}</span></td>
        <td>${p.badge ? `<span class="product-discount-badge">${p.badge}</span>` : '-'}</td>
        <td>
          <button class="table-btn-edit" onclick="openProductEditModal('${p.id}')">✏️ Edit</button>
          <button class="table-btn-delete" onclick="deleteProduct('${p.id}')">🗑️ Delete</button>
        </td>
      </tr>
    `;
  }).join('');
}

let latestAdminOrders = [];

async function renderAdminOrdersList() {
  const ordersListEl = document.getElementById('adminOrdersList');
  if (!ordersListEl) return;

  try {
    const data = await apiFetch('/orders');
    latestAdminOrders = data.orders;
  } catch (err) {
    ordersListEl.innerHTML = `<p style="text-align:center; color:#dc2626; padding:2rem;">${err.message}</p>`;
    return;
  }

  updateAdminStats(latestAdminOrders);

  if (latestAdminOrders.length === 0) {
    ordersListEl.innerHTML = `<p style="text-align:center; color:#64748b; padding:2rem;">No customer orders placed yet.</p>`;
    return;
  }

  ordersListEl.innerHTML = latestAdminOrders.map((o) => {
    return `
      <div class="order-card-admin">
        <div class="order-header-row">
          <div>
            <strong>${o.orderCode}</strong> · <span style="color:#64748b; font-size:0.85rem;">${new Date(o.createdAt).toLocaleString()}</span>
          </div>
          <div>
            <select onchange="changeOrderStatus(${o.id}, this.value)" style="padding:0.35rem 0.65rem; border-radius:6px; border:1px solid #cbd5e1; font-weight:700; font-size:0.82rem;">
              <option value="Order Received" ${o.status === 'Order Received' ? 'selected' : ''}>⏳ Order Received</option>
              <option value="Packing" ${o.status === 'Packing' ? 'selected' : ''}>📦 Packing</option>
              <option value="Out for Delivery" ${o.status === 'Out for Delivery' ? 'selected' : ''}>🛵 Out for Delivery</option>
              <option value="Delivered" ${o.status === 'Delivered' ? 'selected' : ''}>✅ Delivered</option>
            </select>
          </div>
        </div>
        <div style="font-size:0.9rem; margin-bottom:0.5rem;">
          <strong>Customer:</strong> ${o.customer} (<a href="tel:${o.phone}" style="color:#dc2626;">${o.phone}</a>)
        </div>
        <div style="font-size:0.85rem; color:#475569; margin-bottom:0.5rem;">
          <strong>Address:</strong> ${o.address}, Pincode: ${o.pincode}
        </div>
        <div style="background:#f8fafc; padding:0.6rem; border-radius:6px; font-size:0.85rem; margin-bottom:0.5rem;">
          <strong>Items:</strong> ${o.items.map(i => `${i.name} (x${i.qty})`).join(', ')}
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.9rem;">
          <span>Payment: <strong>${o.paymentMethod}</strong> ${o.paymentStatus === 'paid' ? '<span style="color:#16a34a; font-weight:800;">✅ Paid</span>' : o.paymentStatus === 'cod' ? '<span style="color:#f59e0b; font-weight:700;">Collect on Delivery</span>' : ''}</span>
          <span style="font-size:1.15rem; font-weight:800; color:#dc2626;">Total: ₹${o.total}</span>
        </div>
      </div>
    `;
  }).join('');
}

async function changeOrderStatus(orderId, newStatus) {
  try {
    await apiFetch(`/orders/${orderId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus })
    });
    showToast(`Order status updated to: ${newStatus}`);
    renderAdminOrdersList();
    pollAdminNotifications(); // refresh the pending-orders badge immediately
  } catch (err) {
    showToast(err.message || 'Could not update order status.');
  }
}

// Add / Edit Product Modal Logic
function openProductEditModal(productId) {
  editingProductId = productId;
  const modalTitle = document.getElementById('productEditModalTitle');
  const form = document.getElementById('productForm');
  form.reset();

  if (productId) {
    modalTitle.textContent = '✏️ Edit Product';
    const p = products.find(prod => prod.id === productId);
    if (p) {
      document.getElementById('prodName').value = p.name;
      document.getElementById('prodCategory').value = p.category;
      document.getElementById('prodPrice').value = p.price;
      document.getElementById('prodMrp').value = p.mrp || '';
      document.getElementById('prodWeight').value = p.weight || '';
      document.getElementById('prodBadge').value = p.badge || '';
      document.getElementById('prodImage').value = p.image || '';
      document.getElementById('prodDesc').value = p.desc || '';
    }
  } else {
    modalTitle.textContent = '➕ Add New Product';
  }

  document.getElementById('productEditBackdrop').classList.add('active');
}

function closeProductEditModal() {
  document.getElementById('productEditBackdrop').classList.remove('active');
  editingProductId = null;
}

async function handleSaveProduct() {
  const name = document.getElementById('prodName').value.trim();
  const category = document.getElementById('prodCategory').value;
  const price = parseFloat(document.getElementById('prodPrice').value);
  const mrp = parseFloat(document.getElementById('prodMrp').value) || (price + 50);
  const weight = document.getElementById('prodWeight').value.trim();
  const badge = document.getElementById('prodBadge').value.trim();
  const image = document.getElementById('prodImage').value.trim() || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80';
  const description = document.getElementById('prodDesc').value.trim();

  if (!name || isNaN(price)) {
    showToast('Product name and price are required!');
    return;
  }

  try {
    if (editingProductId) {
      await apiFetch(`/products/${editingProductId}`, {
        method: 'PUT',
        body: JSON.stringify({ name, category, price, mrp, weight, badge, image, description })
      });
      showToast(`Product "${name}" updated successfully!`);
    } else {
      await apiFetch('/products', {
        method: 'POST',
        body: JSON.stringify({ name, category, price, mrp, weight, badge, image, description })
      });
      showToast(`New product "${name}" added to catalog!`);
    }

    await loadProducts();
    renderProducts();
    renderDeals();
    await renderAdminProductsTable();
    updateAdminStats(latestAdminOrders);
    closeProductEditModal();
  } catch (err) {
    showToast(err.message || 'Could not save product.');
  }
}

async function deleteProduct(productId) {
  const p = products.find(prod => prod.id === productId);
  if (!p) return;

  if (confirm(`Are you sure you want to remove "${p.name}" from Anantham Supermarket?`)) {
    try {
      await apiFetch(`/products/${productId}`, { method: 'DELETE' });
      await loadProducts();
      renderProducts();
      renderDeals();
      await renderAdminProductsTable();
      updateAdminStats(latestAdminOrders);
      showToast(`Product "${p.name}" deleted.`);
    } catch (err) {
      showToast(err.message || 'Could not delete product.');
    }
  }
}

async function resetDefaultProducts() {
  if (!confirm('Reset catalog to the original default products? This deletes every product currently in the store, including ones you added.')) {
    return;
  }
  try {
    const data = await apiFetch('/products/reset-defaults', { method: 'POST' });
    await loadProducts();
    renderProducts();
    renderDeals();
    await renderAdminProductsTable();
    updateAdminStats(latestAdminOrders);
    showToast(`Catalog restored to ${data.count} default products.`);
  } catch (err) {
    showToast(err.message || 'Could not reset catalog.');
  }
}

// ==========================================================================
// SALES REPORTS: monthly report, frequently purchased products, market
// basket analysis. All computed server-side from real order data - nothing
// here is stored in or trusted from the browser.
// ==========================================================================
async function loadSalesReport() {
  const monthInput = document.getElementById('reportMonthInput');
  if (monthInput && !monthInput.value) {
    monthInput.value = new Date().toISOString().slice(0, 7);
  }
  const month = monthInput ? monthInput.value : '';

  try {
    const [reportData, topProductsData, basketData] = await Promise.all([
      apiFetch(`/admin/analytics/sales-report?month=${encodeURIComponent(month)}`),
      apiFetch('/admin/analytics/top-products?limit=10'),
      apiFetch('/admin/analytics/market-basket?limit=15')
    ]);
    renderSalesReport(reportData);
    renderTopProducts(topProductsData);
    renderMarketBasket(basketData);
  } catch (err) {
    showToast(err.message || 'Could not load sales report.');
  }
}

function renderSalesReport(data) {
  const revenueEl = document.getElementById('repRevenue');
  const ordersEl = document.getElementById('repOrders');
  const avgEl = document.getElementById('repAvgOrder');
  const growthEl = document.getElementById('repRevenueGrowth');

  if (revenueEl) revenueEl.textContent = `₹${data.totalRevenue}`;
  if (ordersEl) ordersEl.textContent = data.totalOrders;
  if (avgEl) avgEl.textContent = `₹${data.avgOrderValue}`;

  if (growthEl) {
    if (data.revenueGrowthPct === null) {
      growthEl.textContent = 'No data for previous month to compare';
      growthEl.style.color = '#94a3b8';
    } else {
      const up = data.revenueGrowthPct >= 0;
      growthEl.textContent = `${up ? '▲' : '▼'} ${Math.abs(data.revenueGrowthPct)}% vs ${data.previousMonth.month}`;
      growthEl.style.color = up ? '#16a34a' : '#dc2626';
    }
  }

  // Daily revenue bars
  const dailyChart = document.getElementById('repDailyChart');
  if (dailyChart) {
    if (data.revenueByDay.length === 0) {
      dailyChart.innerHTML = `<p style="color:#64748b; font-size:0.85rem;">No orders in ${data.month} yet.</p>`;
    } else {
      const maxRevenue = Math.max(...data.revenueByDay.map(d => d.revenue), 1);
      dailyChart.innerHTML = data.revenueByDay.map(d => `
        <div style="display:flex; align-items:center; gap:0.75rem;">
          <span style="width:80px; font-size:0.78rem; color:#64748b; flex-shrink:0;">${d.date.slice(5)}</span>
          <div style="flex:1; background:#f1f5f9; border-radius:4px; overflow:hidden;">
            <div style="width:${(d.revenue / maxRevenue) * 100}%; background:var(--primary); padding:0.3rem 0.5rem; color:#fff; font-size:0.75rem; font-weight:700; white-space:nowrap; border-radius:4px;">₹${d.revenue}</div>
          </div>
          <span style="width:70px; font-size:0.75rem; color:#64748b; text-align:right; flex-shrink:0;">${d.orders} order${d.orders === 1 ? '' : 's'}</span>
        </div>
      `).join('');
    }
  }

  // Revenue by category bars
  const catChart = document.getElementById('repCategoryChart');
  if (catChart) {
    if (data.revenueByCategory.length === 0) {
      catChart.innerHTML = `<p style="color:#64748b; font-size:0.85rem;">No category data for ${data.month} yet.</p>`;
    } else {
      const maxCat = Math.max(...data.revenueByCategory.map(c => c.revenue), 1);
      catChart.innerHTML = data.revenueByCategory.map(c => `
        <div style="display:flex; align-items:center; gap:0.75rem;">
          <span style="width:90px; font-size:0.78rem; color:#64748b; flex-shrink:0; text-transform:capitalize;">${c.category}</span>
          <div style="flex:1; background:#f1f5f9; border-radius:4px; overflow:hidden;">
            <div style="width:${(c.revenue / maxCat) * 100}%; background:#f59e0b; padding:0.3rem 0.5rem; color:#fff; font-size:0.75rem; font-weight:700; white-space:nowrap; border-radius:4px;">₹${c.revenue}</div>
          </div>
          <span style="width:60px; font-size:0.75rem; color:#64748b; text-align:right; flex-shrink:0;">${c.qty} units</span>
        </div>
      `).join('');
    }
  }
}

function renderTopProducts(data) {
  const body = document.getElementById('repTopProductsBody');
  if (!body) return;

  if (data.products.length === 0) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#64748b; padding:1.5rem;">No orders placed yet - once customers start buying, the best sellers will show up here.</td></tr>`;
    return;
  }

  body.innerHTML = data.products.map((p, idx) => `
    <tr>
      <td><strong>#${idx + 1}</strong></td>
      <td><strong>${p.name}</strong></td>
      <td>${p.totalQty}</td>
      <td>${p.orderCount}</td>
      <td>₹${p.totalRevenue}</td>
    </tr>
  `).join('');
}

function renderMarketBasket(data) {
  const body = document.getElementById('repBasketBody');
  if (!body) return;

  if (data.pairs.length === 0) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#64748b; padding:1.5rem;">Not enough repeat order data yet (need at least a couple of orders sharing two or more products).</td></tr>`;
    return;
  }

  body.innerHTML = data.pairs.map(pair => `
    <tr>
      <td><strong>${pair.productA.name}</strong> + <strong>${pair.productB.name}</strong></td>
      <td>${pair.timesBoughtTogether} orders</td>
      <td>${(pair.support * 100).toFixed(1)}%</td>
      <td>${(pair.confidenceAtoB * 100).toFixed(1)}%</td>
      <td><span style="font-weight:800; color:${pair.lift > 1 ? '#16a34a' : '#64748b'};">${pair.lift}${pair.lift > 1 ? ' 🔥' : ''}</span></td>
    </tr>
  `).join('');
}

// ==========================================================================
// ADMIN NEW-ORDER NOTIFICATIONS
// Polls a lightweight summary endpoint while an admin is browsing the site
// (not just while the admin dashboard is open) so a new order gets noticed
// even if the admin is on another tab of the storefront. The badge count is
// "orders not yet marked Delivered" - it goes back down as the admin works
// through them in Customer Orders.
// ==========================================================================
function startAdminNotificationPolling() {
  if (notifyPollTimer) return; // already running
  pollAdminNotifications(); // run once immediately
  notifyPollTimer = setInterval(pollAdminNotifications, 20000); // every 20s
}

function stopAdminNotificationPolling() {
  if (notifyPollTimer) {
    clearInterval(notifyPollTimer);
    notifyPollTimer = null;
  }
  lastSeenOrderId = null;
}

async function pollAdminNotifications() {
  if (!currentUser || currentUser.role !== 'admin') return;

  let data;
  try {
    data = await apiFetch('/orders/notifications/summary');
  } catch (err) {
    return; // stay quiet on transient failures (e.g. session expired mid-poll)
  }

  updateAdminNotifyBadge(data.pendingCount);

  if (lastSeenOrderId === null) {
    // First poll after page load / login - just record the baseline,
    // don't toast for orders that already existed.
    lastSeenOrderId = data.latestOrderId;
    return;
  }

  if (data.latestOrderId > lastSeenOrderId) {
    lastSeenOrderId = data.latestOrderId;
    showToast(`🔔 New order ${data.latestOrderCode} received — ₹${data.latestOrderTotal}!`);
  }
}

function updateAdminNotifyBadge(pendingCount) {
  const badge = document.getElementById('adminNotifyBadge');
  if (!badge) return;
  if (pendingCount > 0) {
    badge.textContent = pendingCount > 99 ? '99+' : pendingCount;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }
}

// Toast Helper
function showToast(message) {
  let toast = document.getElementById('appToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'appToast';
    toast.className = 'toast';
    document.body.appendChild(toast);
  }

  toast.innerHTML = `<span>⚡</span> ${message}`;
  toast.classList.add('show');

  setTimeout(() => {
    toast.classList.remove('show');
  }, 3000);
}


// ---------------------------------------------------------------------------
// ADMIN: CUSTOMER DETAILS & SIGN-IN LOG
// Both endpoints are admin-only on the server (requireAuth + requireAdmin).
// ---------------------------------------------------------------------------
function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// SQLite datetime('now') is UTC without a zone marker - add it so the browser
// converts to the admin's local time correctly.
function fmtDbTime(t) {
  return t ? new Date(String(t).replace(' ', 'T') + 'Z').toLocaleString() : '—';
}

async function loadAdminCustomers() {
  const body = document.getElementById('adminCustomersTableBody');
  if (!body) return;
  try {
    const { customers } = await apiFetch('/admin/customers');
    if (!customers.length) {
      body.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:1.5rem;">No customers yet.</td></tr>';
      return;
    }
    body.innerHTML = customers.map((c) => `
      <tr>
        <td><strong>${escapeHtml(c.name)}</strong>${c.role === 'admin' ? ' <span style="color:#dc2626; font-size:0.75rem; font-weight:700;">ADMIN</span>' : ''}</td>
        <td>${escapeHtml(c.mobile)}</td>
        <td>${escapeHtml(c.address) || '—'}</td>
        <td>${fmtDbTime(c.createdAt)}</td>
        <td>${fmtDbTime(c.lastLoginAt)}</td>
        <td>${c.loginCount}</td>
        <td>${c.orderCount}</td>
        <td>₹${Number(c.totalSpent).toLocaleString('en-IN')}</td>
      </tr>`).join('');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="8" style="color:#dc2626; padding:1.5rem;">${escapeHtml(err.message)}</td></tr>`;
  }
}

async function loadAdminLoginHistory() {
  const body = document.getElementById('adminLoginsTableBody');
  if (!body) return;
  const filter = document.getElementById('loginEventFilter');
  const ev = filter && filter.value ? `?event=${encodeURIComponent(filter.value)}` : '';
  const labels = {
    login: '<span style="color:#16a34a; font-weight:700;">✅ Sign-in</span>',
    failed_login: '<span style="color:#dc2626; font-weight:700;">⚠️ Failed</span>',
    register: '<span style="color:#2563eb; font-weight:700;">🆕 Registered</span>',
    logout: '<span style="color:#64748b; font-weight:700;">🚪 Sign-out</span>'
  };
  try {
    const { history } = await apiFetch('/admin/login-history' + ev);
    if (!history.length) {
      body.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:1.5rem;">No activity recorded yet.</td></tr>';
      return;
    }
    body.innerHTML = history.map((h) => `
      <tr>
        <td>${fmtDbTime(h.createdAt)}</td>
        <td>${labels[h.event] || escapeHtml(h.event)}</td>
        <td>${escapeHtml(h.name) || '<em>unknown</em>'}</td>
        <td>${escapeHtml(h.mobile)}</td>
        <td>${escapeHtml(h.ip) || '—'}</td>
        <td style="max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(h.userAgent)}">${escapeHtml(h.userAgent) || '—'}</td>
      </tr>`).join('');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="6" style="color:#dc2626; padding:1.5rem;">${escapeHtml(err.message)}</td></tr>`;
  }
}
