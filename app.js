import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.1";

const config = window.__FLOWPAY_SUPABASE__;
const basePath = config.basePath || "";
const pathname = window.location.pathname;
const appPath = basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))
  ? pathname.slice(basePath.length) || "/"
  : pathname;
const publicRouteParts = appPath.split("/").filter(Boolean);
const publicCheckoutRoute = (publicRouteParts.length === 1 || publicRouteParts.length === 2)
  && /^[a-z0-9][a-z0-9-]{2,29}$/.test(publicRouteParts[0])
  && (publicRouteParts.length === 1 || /^[a-z0-9]{8,32}$/.test(publicRouteParts[1]));
const routeQuery = new URLSearchParams(window.location.search);
const publicResultRoute = routeQuery.has("checkout") || routeQuery.has("checkout_error");
if (!publicCheckoutRoute && !publicResultRoute) {
const supabase = createClient(config.url, config.publishableKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

let currentUser = null;
let activeEnvironment = sessionStorage.getItem("yenda-pay-environment") === "live" ? "live" : "sandbox";
let payments = [];
let paymentRefunds = [];
let workspaceData = { products: [], payment_links: [], connectors: [], subscriptions: [], invoices: [], developer_apps: [], api_keys: [], webhook_endpoints: [], webhook_deliveries: [] };
let activeFilter = "all";
let activeMethod = "all";
let activeView = "overview";
let workspaceLoad = null;
let providerState = { providers: [], live_enabled: false };
let toastTimer;
const rows = document.querySelector("#paymentRows");
const modal = document.querySelector("#modalBackdrop");
const toast = document.querySelector("#toast");
const authGate = document.querySelector("#authGate");
const appShell = document.querySelector(".app-shell");

function money(value, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
}

const supportedCurrencies = [["MWK", "Malawi Kwacha"], ["USD", "US Dollar"], ["EUR", "Euro"], ["GBP", "British Pound"]];

function merchantAcceptedCurrencies() {
  const saved = currentUser?.user_metadata?.yenda_pay_settings?.accepted_currencies;
  return Array.isArray(saved) ? saved.filter((code) => supportedCurrencies.some(([supported]) => supported === code)) : supportedCurrencies.map(([code]) => code);
}

function currencyOptions(selectedCurrencies = merchantAcceptedCurrencies(), selected = "MWK") {
  return supportedCurrencies.filter(([code]) => selectedCurrencies.includes(code)).map(([code, label]) => `<option value="${code}"${code === selected ? " selected" : ""}>${code} — ${label}</option>`).join("");
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function showToast(message, success = false) {
  toast.textContent = message;
  toast.classList.toggle("success-toast", success);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

async function readableError(error) {
  const response = error?.context;
  if (response && typeof response.clone === "function") {
    const body = await response.clone().json().catch(() => null);
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  }
  return error?.message || "Request failed. Please try again.";
}

function setSignedIn(user) {
  if (currentUser?.id !== user?.id) {
    window.settingsToggles = {};
    window.issuedAppKeys = {};
    window.newWebhookSecret = null;
  }
  currentUser = user;
  authGate.hidden = Boolean(user);
  appShell.hidden = !user;
  if (user) {
    const name = user.user_metadata?.full_name || user.email?.split("@")[0] || "Account";
    const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
    document.querySelector("#profileName").textContent = name;
    document.querySelector("#profileEmail").textContent = user.email || "Signed in";
    document.querySelector("#profileInitials").textContent = initials;
    document.querySelector("#greetingName").textContent = name.split(/\s+/)[0];
    document.querySelector("#workspaceName").textContent = name;
    document.querySelector("#workspaceCrumb").textContent = name;
  }
}

function openModal() {
  modal.querySelector('select[name="currency"]').innerHTML = currencyOptions();
  modal.hidden = false;
  document.body.style.overflow = "hidden";
  modal.querySelector('input[name="customer"]').focus();
}

function checkoutUrl(slug) {
  const username = workspaceData.merchant_profile?.username;
  return username ? `https://yendapay.afrisoft.space/${encodeURIComponent(username)}/${encodeURIComponent(slug)}` : `${config.url}/functions/v1/checkout?slug=${encodeURIComponent(slug)}`;
}

function syncPaymentLinkAmountMode(form) {
  const payerChooses = form.elements.namedItem("amount_mode").value === "customer";
  const amountInput = form.elements.namedItem("amount");
  const amountField = form.querySelector(".fixed-amount-field");
  const interval = form.elements.namedItem("billing_interval");
  amountField.hidden = payerChooses;
  amountInput.required = !payerChooses;
  amountInput.disabled = payerChooses;
  if (payerChooses) interval.value = "";
  interval.disabled = payerChooses;
}

async function refreshProviderStatus() {
  if (!currentUser) return;
  const { data, error } = await supabase.functions.invoke("merchant-api", { body: { action: "provider-status" } });
  if (!error && data) providerState = data;
  const liveButton = document.querySelector('[data-environment="live"]');
  liveButton.disabled = !providerState.live_enabled;
  liveButton.setAttribute("aria-disabled", String(!providerState.live_enabled));
  liveButton.title = providerState.live_enabled ? "Live mode is available through a connected provider" : "Connect a provider with Live credentials before switching to Live";
  if (!providerState.live_enabled && activeEnvironment === "live") {
    activeEnvironment = "sandbox";
    sessionStorage.setItem("yenda-pay-environment", "sandbox");
    document.querySelector('[data-environment="sandbox"]').click();
  }
}

function closeModal() {
  modal.hidden = true;
  document.body.style.overflow = "";
}

function renderPayments() {
  const search = document.querySelector("#searchInput").value.trim().toLowerCase();
  const visible = payments.filter((payment) => {
    const matchesEnvironment = (payment.environment || "test") === (activeEnvironment === "live" ? "live" : "test");
    const matchesFilter = (activeFilter === "all" || payment.status === activeFilter) && matchesEnvironment;
    const matchesMethod = activeMethod === "all" || payment.payment_method === activeMethod;
    const matchesSearch = !search || [payment.payment_id, payment.customer_name, payment.customer_email, payment.payment_method, payment.status, payment.amount]
      .some((part) => String(part || "").toLowerCase().includes(search));
    return matchesFilter && matchesMethod && matchesSearch;
  });

  rows.innerHTML = visible.map((payment) => {
    const name = escapeHtml(payment.customer_name);
    const email = escapeHtml(payment.customer_email);
    const method = escapeHtml(payment.payment_method);
    const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
    const brand = method.startsWith("Mastercard") ? "MC" : method.startsWith("Apple") ? "AP" : method.startsWith("Link") ? "LI" : "VISA";
    const date = new Date(payment.created_at);
    const status = escapeHtml(payment.status);
    const refunds = paymentRefunds.filter((item) => item.payment_id === payment.payment_id);
    const pendingRefund = refunds.find((item) => item.status === "pending");
    const remaining = Math.max(0, Number(payment.amount) - Number(payment.refunded_amount || 0) - refunds.filter((item) => item.status === "pending").reduce((sum,item)=>sum+Number(item.amount),0));
    const refundControl = payment.provider === "paypal" && payment.status === "succeeded" ? pendingRefund ? `<button class="small-action" data-refund-sync="${escapeHtml(pendingRefund.id)}">Check refund</button>` : remaining > 0 ? `<button class="small-action" data-refund-payment="${escapeHtml(payment.payment_id)}" data-remaining="${remaining}">Refund</button>` : `<span class="cell-sub">Refunded</span>` : payment.provider === "paychangu" && payment.status === "succeeded" ? `<span class="cell-sub" title="Issue PayChangu refunds in its merchant dashboard">Manual refund</span>` : "";
    return `<tr>
      <td><span class="payment-id">${escapeHtml(payment.payment_id)}</span><span class="cell-sub">${payment.environment === "live" ? "Live payment" : "Sandbox payment"}</span></td>
      <td><div class="customer-cell"><span class="customer-avatar">${initials}</span><span><span class="customer-name">${name}</span><span class="cell-sub">${email}</span></span></div></td>
      <td>${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</td>
      <td><span class="method-cell"><span class="card-brand ${brand.toLowerCase()}">${brand}</span>${method}</span></td>
      <td><span class="status ${status}">${status[0].toUpperCase() + status.slice(1)}</span></td>
      <td class="amount-cell">${money(Number(payment.amount), payment.currency)}<span class="cell-sub">${refundControl}</span></td>
    </tr>`;
  }).join("");

  if (!visible.length) {
    rows.innerHTML = `<tr><td colspan="6" class="empty-row">${payments.length ? "No payments match this search." : "No payments yet. Create a test payment to get started."}</td></tr>`;
  }
  document.querySelector("#resultCount").textContent = search || activeFilter !== "all"
    ? `Showing ${visible.length} matching payments`
    : `Showing ${visible.length} ${activeEnvironment === "live" ? "Live" : "Sandbox"} payments`;
  document.querySelector('[data-filter="all"] span').textContent = payments.filter((p) => (p.environment || "test") === (activeEnvironment === "live" ? "live" : "test")).length;
  renderMetrics();
}

function renderMetrics() {
  const visiblePayments = payments.filter((p) => (p.environment || "test") === (activeEnvironment === "live" ? "live" : "test"));
  const succeeded = visiblePayments.filter((p) => p.status === "succeeded");
  const succeededUsd = succeeded.filter((p) => p.currency === "USD");
  const total = succeededUsd.reduce((sum, p) => sum + Number(p.amount), 0);
  const average = succeededUsd.length ? total / succeededUsd.length : 0;
  const successRate = visiblePayments.length ? (succeeded.length / visiblePayments.length) * 100 : 0;
  document.querySelector("#volumeValue").textContent = money(total, "USD");
  document.querySelector("#successValue").textContent = succeeded.length.toLocaleString();
  document.querySelector("#aovValue").textContent = money(average, "USD");
  document.querySelector("#rateValue").innerHTML = `${successRate.toFixed(1)}<span class="metric-unit">%</span>`;
  renderChart();
}

let chartMode = "volume";
function renderChart() {
  const days = Number(document.querySelector("#rangeSelect").value.match(/\d+/)?.[0] || 30);
  const now = new Date();
  const start = new Date(now);
  start.setDate(start.getDate() - days + 1);
  const periodDays = Math.ceil(days / 7);
  const values = Array(7).fill(0);
  payments.filter((p) => (p.environment || "test") === (activeEnvironment === "live" ? "live" : "test")).forEach((payment) => {
    const date = new Date(payment.created_at);
    if (date < start || date > now) return;
    const bucket = Math.min(6, Math.floor((date - start) / (periodDays * 86400000)));
    values[bucket] += chartMode === "count" ? 1 : payment.currency === "USD" && payment.status === "succeeded" ? Number(payment.amount) : 0;
  });
  const max = Math.max(...values, 1);
  const step = 900 / 6;
  const points = values.map((value, index) => [index * step, 205 - (value / max) * 185]);
  const path = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  document.querySelector("#chartLine").setAttribute("d", path);
  document.querySelector("#chartArea").setAttribute("d", `${path} L900 220 L0 220 Z`);
  const [dotX, dotY] = points.at(-1);
  document.querySelector("#chartDot").setAttribute("cx", dotX);
  document.querySelector("#chartDot").setAttribute("cy", dotY);
  document.querySelector("#chartYLabels").innerHTML = Array.from({ length: 6 }, (_, index) => {
    const value = max * (5 - index) / 5;
    return `<span>${chartMode === "count" ? Math.round(value) : money(value, "USD")}</span>`;
  }).join("");
  const labels = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start);
    date.setDate(start.getDate() + Math.min(days - 1, index * periodDays));
    return `<span>${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>`;
  });
  document.querySelector("#chartXLabels").innerHTML = labels.join("");
}

async function loadPayments() {
  return loadWorkspaceData();
}

const viewDetails = {
  overview: ["Overview", "Your test payment activity, stored securely in Supabase."],
  payments: ["Payments", "Verified provider payments saved to your account."],
  customers: ["Customers", "Customers represented in your payment and invoice records."],
  subscriptions: ["Subscriptions", "Sample recurring billing records stored in Supabase."],
  invoices: ["Invoices", "Sample invoice records stored in Supabase."],
  "payment-links": ["Payment links", "Hosted checkout pages backed by your connected payment providers."],
  products: ["Products", "Sample catalog items stored in Supabase."],
  connectors: ["Connectors", "Link the services you use to receive payments and manage your records."],
  developers: ["Developers", "Register apps, issue API credentials, and configure signed webhooks."],
  settings: ["Settings", "Manage your business profile, accepted currencies, help, and launch readiness."],
  help: ["Help & launch readiness", "Practical guidance and a live checklist for your Yenda Pay workspace."],
};

function setView(view) {
  if (view === "help") view = "settings";
  if (!viewDetails[view]) return;
  activeView = view;
  const isOverview = view === "overview";
  const isPayments = view === "payments";
  document.querySelector("#welcomeRow").hidden = !isOverview;
  document.querySelector("#metricsGrid").hidden = !isOverview;
  document.querySelector("#chartCard").hidden = !isOverview;
  document.querySelector("#payments").hidden = !(isOverview || isPayments);
  document.querySelector("#extraView").hidden = isOverview || isPayments;
  document.querySelector("#workspaceCrumb").textContent = document.querySelector("#workspaceName").textContent;
  document.querySelector(".breadcrumbs strong").textContent = viewDetails[view][0];
  document.querySelectorAll(".nav-item[data-view]").forEach((link) => link.classList.toggle("active", link.dataset.view === view));
  if (!isOverview && !isPayments) renderExtraView();
}

function renderExtraView() {
  const root = document.querySelector("#extraView");
  const acceptedCurrencies = merchantAcceptedCurrencies();
  const [title, subtitle] = viewDetails[activeView];
  const heading = `<div class="section-heading page-section-heading"><div><p class="eyebrow">WORKSPACE</p><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div></div>`;
  const table = (headers, body) => `<div class="table-scroll"><table class="data-table"><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${body || `<tr><td colspan="${headers.length}" class="empty-row">No records yet.</td></tr>`}</tbody></table></div>`;
  const actionButton = (text, action) => `<button class="button button-primary" data-action="${action}">${escapeHtml(text)}</button>`;
  let content = "";

  if (activeView === "customers") {
    const unique = new Map();
    for (const p of payments) unique.set(p.customer_email.toLowerCase(), { name: p.customer_name, email: p.customer_email, count: 0, totals: {} });
    for (const invoice of workspaceData.invoices) {
      const key = invoice.customer_email.toLowerCase();
      if (!unique.has(key)) unique.set(key, { name: invoice.customer_name, email: invoice.customer_email, count: 0, totals: {} });
    }
    for (const p of payments) unique.get(p.customer_email.toLowerCase()).count++;
    for (const row of workspaceData.invoices) {
      const customer = unique.get(row.customer_email.toLowerCase());
      customer.totals[row.currency] = (customer.totals[row.currency] || 0) + Number(row.amount);
    }
    const rows = [...unique.values()].map((c) => {
      const totals = Object.entries(c.totals).map(([currency, value]) => money(value, currency)).join(" · ") || "—";
      return `<tr><td><strong>${escapeHtml(c.name)}</strong></td><td>${escapeHtml(c.email)}</td><td>${c.count}</td><td>${escapeHtml(totals)}</td></tr>`;
    }).join("");
    content = table(["CUSTOMER", "EMAIL", "PAYMENTS", "INVOICE TOTAL"], rows);
  } else if (activeView === "products") {
    const rows = workspaceData.products.map((p) => `<tr><td><strong>${escapeHtml(p.name)}</strong><span class="cell-sub">${escapeHtml(p.description)}</span></td><td>${escapeHtml(p.platform_type || "website")}</td><td>${escapeHtml(p.billing_type.replace("_", " "))}</td><td>${money(Number(p.price), p.currency)}</td><td><span class="status ${p.active ? "succeeded" : "failed"}">${p.active ? "Active" : "Inactive"}</span></td></tr>`).join("");
    content = `<form id="productForm" class="resource-form"><strong>Add a catalog product</strong><div class="resource-form-fields"><label>Name<input name="name" required maxlength="120" placeholder="Product name" /></label><label>Price<input name="price" type="number" min="0.01" max="1000000" step="0.01" required placeholder="0.00" /></label><label>Currency<select name="currency">${currencyOptions()}</select></label><label>Type<select name="billing_type"><option value="one_time">One time</option><option value="recurring">Recurring</option></select></label><label>Platform<select name="platform_type"><option value="website">Website</option><option value="android">Android app</option><option value="ios">iOS app</option><option value="react_native">React Native</option><option value="desktop">Desktop app</option><option value="api">API / backend</option><option value="other">Other</option></select></label></div><label>Description<input name="description" maxlength="500" placeholder="Short description" /></label><button class="button button-primary" type="submit">Save product</button><p class="developer-note">For integration credentials, register an app in Developers. Catalog products and apps are separate records.</p></form>${table(["PRODUCT", "PLATFORM", "BILLING", "PRICE", "STATUS"], rows)}`;
  } else if (activeView === "payment-links") {
    const rows = workspaceData.payment_links.map((link) => {
      const url = checkoutUrl(link.slug);
      const active = link.status === "active";
      const product = workspaceData.products.find((item) => item.id === link.product_id);
      const amountLabel = link.amount_mode === "customer" ? "Payer enters amount" : `${money(Number(link.amount), link.currency)}${link.billing_interval ? ` / ${link.billing_interval==='monthly'?'month':'year'}` : ''}`;
      return `<article class="link-row"><div class="link-main"><strong>${escapeHtml(link.label)}</strong>${product ? `<span class="cell-sub">Product: ${escapeHtml(product.name)}</span>` : ""}<span class="link-url">${escapeHtml(url)}</span></div><strong class="link-amount">${escapeHtml(amountLabel)}</strong><span class="key-chip">${link.environment === "live" ? "Live" : "Sandbox"}</span><span class="status ${active ? "succeeded" : "failed"}">${active ? "Active" : "Off"}</span><div class="link-actions"><button class="small-action" data-action="copy-link" data-slug="${escapeHtml(link.slug)}">Copy</button><button class="small-action" data-action="show-payment-qr" data-url="${escapeHtml(url)}" data-label="${escapeHtml(link.label)}">QR code</button><button class="small-action" data-action="toggle-link" data-id="${escapeHtml(link.id)}" data-status="${active ? "active" : "inactive"}">${active ? "Turn off" : "Turn on"}</button></div></article>`;
    }).join("");
    const productOptions = workspaceData.products.filter((product) => product.active && acceptedCurrencies.includes(product.currency)).map((product) => `<option value="${escapeHtml(product.id)}">${escapeHtml(product.name)} · ${money(Number(product.price), product.currency)}</option>`).join("");
    const merchantPage = workspaceData.merchant_profile?.username ? `https://yendapay.afrisoft.space/${encodeURIComponent(workspaceData.merchant_profile.username)}` : "";
    content = `<form id="paymentLinkForm" class="link-create-card"><label>Product (optional)<select name="product_id"><option value="">Custom payment</option>${productOptions}</select></label><label>What is it for?<input name="label" required maxlength="120" placeholder="e.g. Website design" /></label><label>Amount type<select name="amount_mode"><option value="fixed">Fixed amount</option><option value="customer">Payer enters amount</option></select></label><label class="fixed-amount-field">Fixed amount<input name="amount" type="number" min="0.01" max="1000000" step="0.01" required placeholder="5000" /></label><label>Currency<select name="currency">${currencyOptions(acceptedCurrencies)}</select></label><label>Billing<select name="billing_interval"><option value="">One-time</option><option value="monthly">Monthly subscription</option><option value="yearly">Yearly subscription</option></select></label><button class="button button-primary" type="submit">Create link</button><p class="link-form-message">${workspaceData.merchant_profile?.username ? `Payment page: https://yendapay.afrisoft.space/${escapeHtml(workspaceData.merchant_profile.username)}. Links use that domain plus your username and a unique link path.` : "First set your unique payment page username in Settings. Your page will use yendapay.afrisoft.space/username."}</p></form>${merchantPage ? `<section class="settings-panel merchant-qr-panel"><div><h3>Share your payment page</h3><p class="developer-note">Customers can scan this QR to see your active payment links.</p></div><button class="button button-secondary" data-action="show-payment-qr" data-url="${escapeHtml(merchantPage)}" data-label="${escapeHtml(workspaceData.merchant_profile.business_name || workspaceData.merchant_profile.username)}">Show payment page QR</button></section>` : ""}<div class="link-list">${rows || `<div class="empty-row">No links yet. Create a checkout link to get started.</div>`}</div><p class="security-note">Customers enter payer-set amounts on hosted checkout. Payment status is verified server-side before appearing in your payment records.</p>`;
  } else if (activeView === "connectors") {
    const connectorCard = (provider, label, description) => {
      const test = providerState.providers.find((item) => item.provider === provider && item.environment === "test");
      const live = providerState.providers.find((item) => item.provider === provider && item.environment === "live");
      const modeText = [test && "Sandbox connected", live && "Live connected"].filter(Boolean).join(" · ") || "Not connected";
      const key = provider;
      const connectedNote = test || live ? `<p class="developer-note">Connected credentials are stored securely and cleared from this form. Re-enter them only to update the connection.</p>` : "";
      return `<article class="connector-design-card"><div class="connector-card-top"><span class="connector-mark">${provider === "paypal" ? "PP" : "PC"}</span><span class="status ${test || live ? "succeeded" : "failed"}">${modeText}</span></div><div><h3>${label}</h3><p>${description}</p></div><form class="connector-credentials" data-provider="${key}"><label>Mode<select name="environment"><option value="test">Sandbox / Test</option><option value="live">Live</option></select></label>${provider === "paypal" ? `<label>Client ID<input name="client_id" autocomplete="off" required></label><label>Client secret<input name="client_secret" type="password" autocomplete="new-password" required></label><label>PayPal webhook ID <span class="developer-note">Optional — Yenda Pay will create or reuse its callback automatically.</span><input name="webhook_id" autocomplete="off" placeholder="Leave blank to configure automatically"></label>` : `<label>Secret API key<input name="api_key" type="password" autocomplete="new-password" required></label><label>Webhook verification secret<input name="webhook_secret" type="password" autocomplete="new-password" required></label>`}<button class="button button-primary" type="submit">${test || live ? "Update credentials" : "Verify and connect"}</button></form>${connectedNote}</article>`;
    };
    const directProviderCard = (mark, name, note) => `<article class="connector-design-card"><div class="connector-card-top"><span class="connector-mark">${mark}</span><span class="status processing">Setup required</span></div><div><h3>${name}</h3><p>Direct merchant API connection. No aggregator will be used.</p><p class="developer-note">${note}</p></div><button class="button button-secondary" disabled>Waiting for official API access</button></article>`;
    content = `<div class="connector-design-grid">${connectorCard("paychangu","PayChangu","Hosted checkout for Malawi and international payments. Uses separate Test and Live API keys.")}${connectorCard("paypal","PayPal","Orders v2 hosted checkout. Uses separate Sandbox and Live app credentials.")}${directProviderCard("AM","Airtel Money","Enable this after Airtel provides your Malawi collection API specification, merchant ID, credentials, and callback/signature requirements.")}${directProviderCard("TM","TNM Mpamba","Enable this after TNM provides the Mpamba merchant collection API specification, credentials, and callback/signature requirements.")}${directProviderCard("NB","National Bank","Enable this after National Bank provides its online merchant collection API specification, credentials, and callback/signature requirements.")}<article class="connector-design-card"><div class="connector-card-top"><span class="connector-mark">SB</span><span class="status succeeded">Managed</span></div><div><h3>Supabase</h3><p>Stores your Yenda Pay accounts, products, checkout sessions, and payment records.</p></div><button class="button button-secondary" disabled>Connected</button></article></div><p class="security-note">Provider credentials are sent only to the Edge Function and stored in Supabase Vault. Direct mobile money and bank adapters will be enabled only against each provider’s official API specification.</p>`;
  } else if (activeView === "developers") {
    const platformLabels = {website:"Website",android:"Android",ios:"iOS",react_native:"React Native",desktop:"Desktop",api:"API / backend",other:"Other"};
    const apps = workspaceData.developer_apps.map((app) => {
      const keys = workspaceData.api_keys.filter((key) => key.app_id === app.id && !key.revoked_at);
      const universalKeys = keys.filter((key) => key.environment === "both");
      const visibleKeys = (universalKeys.length ? universalKeys : keys.filter((key) => key.environment === (activeEnvironment === "live" ? "live" : "test"))).map((key) => `<span class="key-chip">${key.key_type === "publishable" ? "Publishable key" : "Secret key"}: <code>${escapeHtml(key.key_prefix)}…</code></span>`).join("");
      const hasUniversalPair = universalKeys.length > 0;
      const exists = hasUniversalPair || keys.some((key) => key.environment === (activeEnvironment === "live" ? "live" : "test"));
      const fresh = window.issuedAppKeys?.[app.id]?.universal;
      const keyControls = `<div class="key-lifecycle-row"><strong>API keys</strong><span>${hasUniversalPair ? "Active in Sandbox and Live" : exists ? "Active for this mode · replace once for both" : "Not generated"}</span><button class="small-action" data-action="rotate-api-keys" data-id="${escapeHtml(app.id)}">${exists ? "Replace keys" : "Generate keys"}</button>${exists ? `<button class="small-action danger-action" data-action="delete-api-keys" data-id="${escapeHtml(app.id)}">Delete keys</button>` : ""}${fresh ? `<div class="new-keys"><strong>Copy these now. The secret is shown only this time.</strong><code>Publishable: ${escapeHtml(fresh.publishable)}</code><code>Secret: ${escapeHtml(fresh.secret)}</code><button class="small-action" data-action="copy-env-keys" data-id="${escapeHtml(app.id)}" data-environment="both">Copy key pair</button></div>` : ""}</div>`;
      return `<article class="app-record"><div><strong>${escapeHtml(app.name)}</strong><span class="cell-sub">${escapeHtml(platformLabels[app.platform_type] || app.platform_type)} · created ${new Date(app.created_at).toLocaleDateString()}</span></div><div class="key-chips">${visibleKeys || "No active keys"}</div><div class="key-lifecycle">${keyControls}</div></article>`;
    }).join("");
    const endpoints = workspaceData.webhook_endpoints.map((item) => `<article class="app-record"><div><strong>${escapeHtml(item.url)}</strong><span class="cell-sub">${item.enabled ? "Enabled" : "Disabled"} · ${new Date(item.created_at).toLocaleDateString()}</span></div><div class="link-actions"><button class="small-action" data-action="test-webhook" data-id="${escapeHtml(item.id)}">Send test</button><button class="small-action" data-action="toggle-webhook" data-id="${escapeHtml(item.id)}" data-enabled="${item.enabled}">${item.enabled ? "Pause" : "Enable"}</button><button class="small-action danger-action" data-action="delete-webhook" data-id="${escapeHtml(item.id)}">Delete</button></div></article>`).join("");
    const deliveries = workspaceData.webhook_deliveries.slice(0,10).map((item) => `<tr><td><code>${escapeHtml(item.event_type)}</code></td><td>${escapeHtml(item.last_status_code || "Pending")}</td><td>${escapeHtml(item.attempt_count)}</td><td>${item.delivered_at ? "Delivered" : escapeHtml(item.last_error || "Queued")}</td></tr>`).join("");
    const hasAccountKeyApp = workspaceData.developer_apps.some((app) => app.name === "Yenda Pay Account API" && app.platform_type === "api");
    const accountKeyCard = hasAccountKeyApp ? "" : `<section class="developer-card account-key-card"><h3>Merchant account API keys</h3><p class="developer-note">Generate one unique API key pair for this signed-in merchant account. Another account receives different keys. The same pair works in Sandbox and Live; the selected mode controls payment processing. The secret is shown once.</p><button class="button button-primary" data-action="create-account-keys">Generate my account keys</button></section>`;
    const providerWebhookBase = "https://api.yendapay.afrisoft.space/functions/v1/checkout";
    content = `<div class="developer-stack">${accountKeyCard}<section class="developer-card"><h3>Register an app</h3><p class="developer-note">Each app gets one account-scoped publishable/secret key pair that works in both Sandbox and Live. The selected mode controls which provider credentials process the payment. Keys are generated on the server, stored as hashes, and secrets are shown only when issued.</p><form id="developerAppForm" class="resource-form"><div class="resource-form-fields"><label>App name<input name="name" maxlength="120" required placeholder="My storefront" /></label><label>Platform<select name="platform_type"><option value="website">Website</option><option value="android">Android app</option><option value="ios">iOS app</option><option value="react_native">React Native</option><option value="desktop">Desktop app</option><option value="api">API / backend</option><option value="other">Other</option></select></label></div><label>Description<input name="description" maxlength="500" placeholder="What will this app use Yenda Pay for?" /></label><button class="button button-primary" type="submit">Create app and keys</button></form>${apps || `<div class="empty-row">No integration apps yet.</div>`}</section><section class="developer-card"><h3>Your app's webhook destination</h3><p class="developer-note">This is where Yenda Pay sends payment events to your app. It is different from the customer checkout page. Your checkout links already use <strong>https://yendapay.afrisoft.space/{username}/{link}</strong>. Leave this field empty until you have a server endpoint that can receive HTTPS POST requests; GitHub Pages cannot receive them.</p><form id="webhookForm" class="webhook-input-row"><input name="url" type="url" required placeholder="https://your-server.example/webhooks/yenda"/><button class="button button-primary" type="submit">Add endpoint</button></form><div class="webhook-list">${endpoints || `<p class="developer-note">No app webhook destination configured.</p>`}</div>${window.newWebhookSecret ? `<div class="new-keys"><strong>Copy your webhook signing secret now</strong><code>${escapeHtml(window.newWebhookSecret)}</code><button class="small-action" data-action="copy-webhook-secret">Copy signing secret</button></div>` : ""}</section><section class="developer-card"><h3>Payment provider callbacks</h3><p class="developer-note">PayPal creates or reuses its webhook when you connect PayPal. PayChangu must be pointed to its webhook URL in <strong>Settings → API &amp; Webhooks</strong> in your PayChangu account. Use the current project URLs below until the branded API domain is activated in Supabase Custom Domains.</p><div class="developer-note">Current PayPal webhook: <code>${escapeHtml(config.url)}/functions/v1/checkout?action=paypal-webhook</code><br>Current PayChangu webhook: <code>${escapeHtml(config.url)}/functions/v1/checkout?action=paychangu-webhook</code><br>PayChangu checkout IPN callback (set automatically per payment): <code>${escapeHtml(config.url)}/functions/v1/checkout?action=paychangu-callback</code><br><br>Branded PayPal webhook after API domain setup: <code>${escapeHtml(providerWebhookBase)}?action=paypal-webhook</code><br>Branded PayChangu webhook after API domain setup: <code>${escapeHtml(providerWebhookBase)}?action=paychangu-webhook</code></div></section><section class="developer-card"><div class="key-lifecycle-row"><h3>Recent webhook deliveries</h3><button class="small-action" data-action="retry-webhooks">Retry failed deliveries</button></div>${table(["EVENT","HTTP","ATTEMPTS","RESULT"],deliveries)}</section><section class="developer-card"><h3>Hosted checkout</h3><p class="developer-note">Create one-time links or PayPal subscription links from your backend. Never ship a secret key in browser or mobile app code. Set billing_interval to monthly or yearly to create a subscription link.</p><pre class="code-sample">POST https://api.yendapay.afrisoft.space/functions/v1/merchant-api
Authorization: Bearer sk_yenda_…
Content-Type: application/json

{"action":"create-payment-link","label":"Order 123","amount":1000,"currency":"MWK","environment":"test"}
{"action":"create-payment-link","label":"Customer chooses amount","amount_mode":"customer","currency":"MWK","environment":"test"}
{"action":"create-payment-link","label":"Pro plan","amount":10,"currency":"USD","billing_interval":"monthly","environment":"test"}

Use the returned checkout_url in your app. Keep sk_yenda_… on your server only.</pre></section></div>`;
  } else if (activeView === "subscriptions") {
    const rows = workspaceData.subscriptions.map((s) => `<tr><td><strong>${escapeHtml(s.customer_name)}</strong><span class="cell-sub">${escapeHtml(s.customer_email)}</span></td><td>${escapeHtml(s.product_name)}</td><td>${money(Number(s.amount), s.currency)} / ${escapeHtml(s.billing_interval)}</td><td><span class="status ${s.status === "active" ? "succeeded" : s.status === "past_due" ? "processing" : "failed"}">${escapeHtml(s.status.replace("_", " "))}</span></td><td>${s.next_invoice_at ? new Date(`${s.next_invoice_at}T00:00:00`).toLocaleDateString() : "—"}</td><td>${s.provider === "paypal" && s.provider_subscription_id && s.status !== "canceled" ? `<button class="small-action danger-action" data-action="cancel-subscription" data-id="${escapeHtml(s.id)}">Cancel</button>` : "—"}</td></tr>`).join("");
    content = table(["CUSTOMER", "PLAN", "BILLING", "STATUS", "NEXT INVOICE", "ACTION"], rows);
  } else if (activeView === "invoices") {
    const rows = workspaceData.invoices.map((i) => `<tr><td><strong>${escapeHtml(i.id)}</strong></td><td>${escapeHtml(i.customer_name)}<span class="cell-sub">${escapeHtml(i.customer_email)}</span></td><td>${escapeHtml(i.description)}</td><td><span class="status ${i.status === "paid" ? "succeeded" : i.status === "due" ? "processing" : "failed"}">${escapeHtml(i.status)}</span></td><td>${money(Number(i.amount), i.currency)}</td><td>${new Date(`${i.due_date}T00:00:00`).toLocaleDateString()}</td></tr>`).join("");
    content = table(["INVOICE", "CUSTOMER", "DESCRIPTION", "STATUS", "AMOUNT", "DUE"], rows);
  } else if (activeView === "settings") {
    const settings = currentUser?.user_metadata?.yenda_pay_settings || {};
    const toggles = { email: true, sms: false, ...(settings.notifications || {}) };
    const currencyChecks = supportedCurrencies.map(([code, label]) => `<label class="currency-choice"><input type="checkbox" name="accepted_currencies" value="${code}" ${acceptedCurrencies.includes(code) ? "checked" : ""}><span><strong>${code}</strong><small>${label}</small></span></label>`).join("");
    const liveConnected = providerState.providers.some((item) => item.environment === "live");
    const livePayments = payments.filter((item) => item.environment === "live" && item.status === "succeeded" && item.provider);
    const webhookReady = workspaceData.webhook_endpoints.some((item) => item.enabled);
    const supportEmail = String(settings.support_email || "").trim();
    const readiness = [
      ["Live provider", liveConnected, liveConnected ? "A Live provider credential is connected." : "Connect and verify an approved Live provider in Connectors."],
      ["Live collection", livePayments.length > 0, livePayments.length ? `${livePayments.length} provider-confirmed Live payment${livePayments.length === 1 ? "" : "s"} recorded.` : "No provider-confirmed Live payment is recorded yet. A sandbox payment does not count."],
      ["Merchant webhook", webhookReady, webhookReady ? "At least one merchant webhook endpoint is enabled." : "Add and test an HTTPS endpoint in Developers if your integration needs payment events."],
      ["Support contact", Boolean(supportEmail), supportEmail ? `Workspace support email: ${escapeHtml(supportEmail)}` : "Add the support inbox your customers can reach here in Settings."],
    ].map(([label, ready, detail]) => `<article class="readiness-item"><span class="status ${ready ? "succeeded" : "processing"}">${ready ? "Ready" : "Needs setup"}</span><div><strong>${label}</strong><p>${detail}</p></div></article>`).join("");
    const helpSettings = `<section class="settings-panel launch-panel"><h3>Launch readiness</h3><p class="developer-note">These checks use this signed-in workspace's provider connections and payment records. Live collection requires a provider-confirmed Live payment.</p><div class="readiness-list">${readiness}</div><div class="launch-links"><a class="button button-secondary" href="#connectors" data-view="connectors">Open Connectors</a><a class="button button-secondary" href="#developers" data-view="developers">Open Developers</a></div></section><section class="settings-panel help-panel"><h3>Help center</h3><details><summary>How do I safely test checkout?</summary><p>Keep the dashboard in Sandbox and use your provider's sandbox credentials and test accounts. Sandbox payments do not move real money.</p></details><details><summary>What does Live mode do?</summary><p>Live mode sends customers to your provider's production checkout and can charge real money. Verify Live credentials before creating a Live link.</p></details><details><summary>Where do collected funds go?</summary><p>Funds settle under the connected provider's merchant agreement and schedule. Yenda Pay does not currently hold merchant funds or initiate payouts.</p></details><details><summary>How do I receive payment events?</summary><p>Register an HTTPS endpoint in Developers, store its signing secret on your server, and use Send test to verify delivery. Never put a webhook signing secret in browser or mobile code.</p></details><details><summary>How can customers contact my business?</summary><p>Set your business support email and phone in the profile above so buyers can reach you.</p></details></section>`;
    const options = [
      ["email", "Email receipt preference", "Preference saved only; receipt delivery is not configured."],
      ["sms", "SMS alert preference", "Preference saved only; SMS delivery is not configured."],
    ].map(([key, label, description]) => `<div class="settings-toggle-row"><div><strong>${label}</strong><span>${description}</span></div><button class="settings-switch ${toggles[key] ? "on" : ""}" type="button" data-action="setting-toggle" data-key="${key}" aria-pressed="${Boolean(toggles[key])}" aria-label="${label}">${toggles[key] ? "On" : "Off"}</button></div>`).join("");
    content = `<form id="settingsForm" class="settings-screen"><section class="settings-panel"><h3>Business profile</h3><div class="settings-fields"><label>Business name<input name="business_name" value="${escapeHtml(settings.business_name || "")}" placeholder="Your business name" maxlength="120" /></label><label>Payment page username<input name="username" value="${escapeHtml(workspaceData.merchant_profile?.username || "")}" placeholder="your-business" pattern="[a-z0-9][a-z0-9-]{2,29}" maxlength="30" required /><span class="field-hint">Your public page: https://yendapay.afrisoft.space/<span data-username-preview>${escapeHtml(workspaceData.merchant_profile?.username || "your-business")}</span></span></label><label>Support email<input name="support_email" type="email" value="${escapeHtml(settings.support_email || "")}" placeholder="you@example.com" maxlength="254" /></label><label>Phone<input name="phone" type="tel" value="${escapeHtml(settings.phone || "")}" placeholder="+265" maxlength="32" /></label></div></section><section class="settings-panel"><h3>Accepted currencies</h3><p class="developer-note">Choose the currencies available for payment links and API checkout. Disabling a currency also pauses existing links in that currency. Provider availability still depends on the selected mode and the currency each provider supports.</p><div class="currency-choice-grid">${currencyChecks}</div></section><section class="settings-panel"><h3>Payouts</h3><p class="developer-note">Payout setup is unavailable until a provider offers a server-side payout integration. No account or phone details are collected here. Check your provider dashboard for settlement.</p></section><section class="settings-panel"><h3>Notification preferences</h3><div class="settings-toggle-list">${options}</div></section><div class="settings-save-row"><button class="button button-primary" type="submit">Save changes</button><span id="settingsSaveMessage" role="status"></span></div><p class="settings-demo-note">Your public payment page lists active links. Each link opens hosted checkout using the provider you connected.</p></form><section class="settings-panel settings-account-panel"><h3>Account profile</h3><p class="developer-note">Signed in as ${escapeHtml(currentUser?.email || "")}</p><form id="profileForm" class="account-profile-form"><label>Display name<input name="full_name" value="${escapeHtml(currentUser?.user_metadata?.full_name || "")}" maxlength="100" /></label><button class="button button-secondary" type="submit">Save display name</button></form></section>${helpSettings}`;
  }
  root.innerHTML = `${heading}<div class="resource-content">${content}</div>`;
  const paymentLinkForm = root.querySelector("#paymentLinkForm");
  if (paymentLinkForm) syncPaymentLinkAmountMode(paymentLinkForm);
}

async function loadWorkspaceData() {
  if (!currentUser) return;
  if (workspaceLoad) return workspaceLoad;
  workspaceLoad = (async () => {
    const [paymentResult, ...resources] = await Promise.all([
      supabase.from("payments").select("payment_id, customer_name, customer_email, amount, currency, payment_method, status, environment, provider, provider_capture_id, refunded_amount, created_at").not("provider", "is", null).order("created_at", { ascending: false }).limit(500),
      supabase.from("payment_refunds").select("id,payment_id,amount,currency,status,created_at").order("created_at",{ascending:false}),
      supabase.from("products").select("id, name, description, price, currency, billing_type, platform_type, active, created_at").order("created_at", { ascending: false }),
      supabase.from("payment_links").select("id, product_id, label, slug, amount_mode, amount, currency, status, clicks, environment, billing_interval, created_at").order("created_at", { ascending: false }),
      supabase.from("connectors").select("id, provider, display_name, status, environment").order("display_name"),
      supabase.from("subscriptions").select("id, customer_name, customer_email, product_name, amount, currency, billing_interval, status, next_invoice_at, provider, provider_subscription_id, created_at").order("created_at", { ascending: false }),
      supabase.from("invoices").select("id, customer_name, customer_email, description, amount, currency, status, due_date, issued_at").order("issued_at", { ascending: false }),
      supabase.from("developer_apps").select("id,name,platform_type,description,created_at").order("created_at", { ascending: false }),
      supabase.from("api_keys").select("id,app_id,environment,key_type,key_prefix,revoked_at,created_at").order("created_at", { ascending: false }),
      supabase.from("webhook_endpoints").select("id,url,enabled,created_at").order("created_at", { ascending: false }),
      supabase.from("webhook_deliveries").select("id,event_type,last_status_code,attempt_count,last_error,delivered_at,created_at").order("created_at", { ascending: false }).limit(20),
      supabase.from("merchant_profiles").select("username,business_name").maybeSingle(),
    ]);
    if (paymentResult.error) showToast(`Could not load payments: ${paymentResult.error.message}`);
    else payments = paymentResult.data || [];
    const keys = ["payment_refunds", "products", "payment_links", "connectors", "subscriptions", "invoices", "developer_apps", "api_keys", "webhook_endpoints", "webhook_deliveries", "merchant_profile"];
    keys.forEach((key, index) => {
      if (resources[index].error) showToast(`Could not load ${key.replace("_", " ")}: ${resources[index].error.message}`);
      else workspaceData[key] = resources[index].data || [];
    });
    paymentRefunds = workspaceData.payment_refunds || [];
    document.querySelector("#paymentsNavCount").textContent = payments.length;
    await refreshProviderStatus();
    renderPayments();
    renderExtraView();
  })().finally(() => { workspaceLoad = null; });
  return workspaceLoad;
}

document.querySelector("#authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const email = String(form.get("email")).trim().toLowerCase();
  const password = String(form.get("password"));
  const name = String(form.get("name") || "").trim();
  const signup = document.querySelector("#authMode").value === "signup";
  const button = document.querySelector("#authSubmit");
  button.disabled = true;
  button.textContent = signup ? "Creating account…" : "Signing in…";
  try {
    const result = signup
      ? await supabase.auth.signUp({ email, password, options: { data: { full_name: name } } })
      : await supabase.auth.signInWithPassword({ email, password });
    if (result.error) {
      document.querySelector("#authMessage").textContent = result.error.message;
      return;
    }
    if (signup && !result.data.session) {
      document.querySelector("#authMessage").textContent = "Check your email to confirm your account, then sign in.";
      return;
    }
    document.querySelector("#authMessage").textContent = "";
    setSignedIn(result.data.user);
    await loadPayments();
  } catch (error) {
    document.querySelector("#authMessage").textContent = error.message || "Could not connect. Check your connection and try again.";
  } finally {
    button.disabled = false;
    button.textContent = document.querySelector("#authMode").value === "signup" ? "Create account" : "Sign in";
  }
});

document.querySelector("#authToggle").addEventListener("click", () => {
  const signup = document.querySelector("#authMode").value !== "signup";
  document.querySelector("#authMode").value = signup ? "signup" : "signin";
  document.querySelector("#authNameField").hidden = !signup;
  document.querySelector("#authName").required = signup;
  document.querySelector("#authPassword").autocomplete = signup ? "new-password" : "current-password";
  document.querySelector("#authTitle").textContent = signup ? "Create your account" : "Sign in";
  document.querySelector("#authCopy").textContent = signup ? "Set up your secure Yenda Pay workspace." : "Please log in to continue to your account.";
  document.querySelector("#authSubmit").textContent = signup ? "Create account" : "Sign in";
  document.querySelector("#authTogglePrompt").textContent = signup ? "Already have an account?" : "Need an account?";
  document.querySelector("#authToggle").textContent = signup ? "Sign in" : "Create one";
  document.querySelector("#authPassword").type = "password";
  document.querySelector("#passwordToggle").textContent = "Show";
  document.querySelector("#passwordToggle").setAttribute("aria-label", "Show password");
  document.querySelector("#passwordToggle").setAttribute("aria-pressed", "false");
  document.querySelector("#authMessage").textContent = "";
});

document.querySelector("#passwordToggle").addEventListener("click", () => {
  const password = document.querySelector("#authPassword");
  const visible = password.type === "password";
  password.type = visible ? "text" : "password";
  document.querySelector("#passwordToggle").textContent = visible ? "Hide" : "Show";
  document.querySelector("#passwordToggle").setAttribute("aria-label", `${visible ? "Hide" : "Show"} password`);
  document.querySelector("#passwordToggle").setAttribute("aria-pressed", String(visible));
});

document.querySelector("#profileButton").addEventListener("click", async () => {
  const { error } = await supabase.auth.signOut();
  if (error) showToast("Could not sign out. Please try again.");
  else { payments = []; setSignedIn(null); }
});

document.querySelector("#createPaymentBtn").addEventListener("click", openModal);
document.querySelector("#createPaymentPageBtn").addEventListener("click", openModal);
document.querySelectorAll(".mode-switch-option").forEach((button) => {
  const selected = button.dataset.environment === activeEnvironment;
  button.classList.toggle("selected", selected);
  button.setAttribute("aria-pressed", String(selected));
  button.addEventListener("click", async () => {
    if (button.dataset.environment === "live") {
      await refreshProviderStatus();
      if (!providerState.live_enabled) {
        showToast("Connect and verify a Live provider credential before switching to Live.");
        return;
      }
    }
    activeEnvironment = button.dataset.environment;
    sessionStorage.setItem("yenda-pay-environment", activeEnvironment);
    document.querySelectorAll(".mode-switch-option").forEach((option) => {
      const selected = option === button;
      option.classList.toggle("selected", selected);
      option.setAttribute("aria-pressed", String(selected));
    });
    document.querySelector("#modeSwitchNote").classList.toggle("visible", activeEnvironment === "live");
    document.querySelector("#modeSwitchNote").setAttribute("aria-hidden", String(activeEnvironment !== "live"));
    document.querySelector("#modeSwitchNote").textContent = activeEnvironment === "live" ? "Live payments · real charges" : "";
    renderPayments();
    if (activeView === "developers") renderExtraView();
    if (activeEnvironment === "live") {
      showToast("Live mode enabled. Checkout links will charge through your connected Live provider.");
    } else {
      showToast("Sandbox mode selected.", true);
    }
  });
});
document.querySelector("#modeSwitchNote").classList.toggle("visible", activeEnvironment === "live");
document.querySelector("#modeSwitchNote").setAttribute("aria-hidden", String(activeEnvironment !== "live"));
document.querySelector("#modeSwitchNote").textContent = activeEnvironment === "live" ? "Live payments · real charges" : "";
document.querySelector("#closeModal").addEventListener("click", closeModal);
document.querySelector("#cancelModal").addEventListener("click", closeModal);
modal.addEventListener("click", (event) => { if (event.target === modal) closeModal(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !modal.hidden) closeModal(); });

document.querySelector("#paymentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) return;
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const amount = Number(form.get("amount"));
  const button = formElement.querySelector('[type="submit"]');
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
    showToast("Enter an amount greater than 0 and no more than 1,000,000.");
    return;
  }
  button.disabled = true;
  button.textContent = activeEnvironment === "live" ? "Opening Live checkout…" : "Opening Sandbox checkout…";
  try {
    const { data, error } = await supabase.functions.invoke("merchant-api", { body: { action:"create-checkout-link", label:String(form.get("label") || "Dashboard checkout"), amount, currency:String(form.get("currency")), environment:activeEnvironment } });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    closeModal();
    location.assign(data.checkout_url);
  } catch (error) {
    showToast(`Could not create checkout: ${await readableError(error)}`);
  } finally {
    button.disabled = false;
    button.innerHTML = "Continue to checkout <span>→</span>";
  }
});

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => {
  activeFilter = tab.dataset.filter;
  document.querySelectorAll(".tab").forEach((item) => item.classList.toggle("active", item === tab));
  renderPayments();
}));
document.querySelector("#searchInput").addEventListener("input", renderPayments);
rows.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-refund-payment], [data-refund-sync]");
  if (!button) return;
  try {
    button.disabled = true;
    let action;
    if (button.dataset.refundPayment) {
      const maximum = Number(button.dataset.remaining);
      const input = prompt(`Refund amount (up to ${maximum.toFixed(2)}). Enter the full remaining amount or a partial amount:`, maximum.toFixed(2));
      if (input === null) return;
      const amount = Number(input);
      if (!Number.isFinite(amount) || amount <= 0 || amount > maximum) throw new Error("Enter an amount within the remaining refundable balance.");
      const currency = payments.find(p=>p.payment_id===button.dataset.refundPayment)?.currency;
      if (!confirm(`Send a ${money(amount,currency)} refund to PayPal? This action cannot be undone.`)) return;
      action = {action:"refund-payment",payment_id:button.dataset.refundPayment,amount};
    } else action = {action:"sync-payment-refund",refund_id:button.dataset.refundSync};
    const {data,error}=await supabase.functions.invoke("merchant-api",{body:action});
    if(error) throw error;
    if(data?.error) throw new Error(data.error);
    showToast(data.message || "Refund status updated.",true);
    workspaceLoad = null;
    await loadWorkspaceData();
  } catch(error) { showToast(error.message || "Refund request failed."); }
  finally { button.disabled = false; }
});

document.querySelector("#exportBtn").addEventListener("click", () => {
  const heading = ["Payment ID", "Customer", "Email", "Date", "Method", "Status", "Amount", "Currency"];
  const records = payments.filter((p) => (p.environment || "test") === (activeEnvironment === "live" ? "live" : "test")).map((p) => [p.payment_id, p.customer_name, p.customer_email, new Date(p.created_at).toISOString(), p.payment_method, p.status, Number(p.amount).toFixed(2), p.currency]);
  const csv = [heading, ...records].map((record) => record.map((field) => {
    const safe = String(field).replace(/^[\s\u0000-\u001f]*[=+@-]/, (prefix) => `${prefix[0] === "-" ? "'" : "'"}${prefix}`);
    return `"${safe.replaceAll('"', '""')}"`;
  }).join(",")).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "yenda-pay-payments.csv";
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("Payments exported as CSV", true);
});

document.querySelector("#methodFilter").addEventListener("change", (event) => {
  activeMethod = event.currentTarget.value;
  renderPayments();
});
document.querySelector("#rangeSelect").addEventListener("change", renderChart);
document.querySelectorAll("[data-chart]").forEach((button) => button.addEventListener("click", () => {
  chartMode = button.dataset.chart;
  document.querySelectorAll("[data-chart]").forEach((item) => item.classList.toggle("selected", item === button));
  renderChart();
}));
document.querySelector("#menuBtn").addEventListener("click", () => document.querySelector("#sidebar").classList.toggle("open"));
document.querySelector("#upgradeBtn").addEventListener("click", () => setView("settings"));
document.querySelectorAll(".nav-item[data-view]").forEach((link) => link.addEventListener("click", (event) => {
  event.preventDefault();
  setView(link.dataset.view);
  history.pushState(null, "", link.getAttribute("href"));
  document.querySelector("#sidebar").classList.remove("open");
}));
window.addEventListener("hashchange", () => {
  const route = location.hash.slice(1);
  if (viewDetails[route]) setView(route);
});

document.querySelector("#extraView").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const values = new FormData(form);
  try {
    if (form.id === "productForm") {
      const price = Number(values.get("price"));
      if (!Number.isFinite(price) || price <= 0 || price > 1000000) throw new Error("Enter a price between 0 and 1,000,000.");
      const { error } = await supabase.from("products").insert({
        user_id: currentUser.id,
        name: String(values.get("name")).trim(),
        description: String(values.get("description") || "").trim(),
        price,
        currency: String(values.get("currency")),
        billing_type: String(values.get("billing_type")),
        platform_type: String(values.get("platform_type")),
      });
      if (error) throw error;
      await loadWorkspaceData();
      showToast("Product saved to Supabase", true);
    } else if (form.id === "paymentLinkForm") {
      const label = String(values.get("label") || "").trim();
      const amountMode = String(values.get("amount_mode") || "fixed");
      const amount = amountMode === "customer" ? null : Number(values.get("amount"));
      if (amountMode === "fixed" && (!Number.isFinite(amount) || amount <= 0 || amount > 1000000)) throw new Error("Enter an amount between 0 and 1,000,000.");
      const { data, error } = await supabase.functions.invoke("merchant-api", { body: { action:"create-checkout-link", product_id:String(values.get("product_id") || "") || null, amount_mode:amountMode, label, amount, currency:String(values.get("currency")), billing_interval:String(values.get("billing_interval")||"") || null, environment:activeEnvironment } });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast("Hosted checkout link created", true);
    } else if (form.matches(".connector-credentials")) {

      const payload = Object.fromEntries(values.entries());
      payload.environment = String(values.get("environment"));
      payload.action = `connect-${form.dataset.provider}`;
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:payload });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const status = await refreshProviderStatus();
      const connected = status.providers.some((item) => item.provider === form.dataset.provider && item.environment === payload.environment);
      if (!connected) throw new Error("The provider accepted the connection, but Yenda Pay could not confirm it was saved. Refresh and check the connector status.");
      form.reset();
      renderExtraView();
      const connectorName = {paypal:"PayPal",paychangu:"PayChangu"}[form.dataset.provider] || form.dataset.provider;
      showToast(`${connectorName} ${payload.environment === "live" ? "Live" : "Sandbox"} credentials verified and connected`, true);
    } else if (form.id === "developerAppForm") {
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"create-app",name:String(values.get("name")||""),platform_type:String(values.get("platform_type")),description:String(values.get("description")||"")} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      window.issuedAppKeys = { ...(window.issuedAppKeys||{}), [data.app.id]:{universal:data.test,test:data.test,live:data.live} };
      await loadWorkspaceData();
      setView("developers");
      showToast("App registered. Copy the secret key now; it will not be shown again.", true);
    } else if (form.id === "webhookForm") {
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"create-webhook-endpoint",url:String(values.get("url")||"")} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      window.newWebhookSecret = data.signing_secret;
      await loadWorkspaceData();
      setView("developers");
      showToast("Webhook endpoint added. Copy the signing secret now.", true);
    } else if (form.id === "settingsForm") {
      const notifications = Object.fromEntries([...form.querySelectorAll(".settings-switch")].map((toggle) => [toggle.dataset.key, toggle.getAttribute("aria-pressed") === "true"]));
      const accepted_currencies = [...form.querySelectorAll('input[name="accepted_currencies"]:checked')].map((item) => item.value);
      if (!accepted_currencies.length) throw new Error("Select at least one accepted currency.");
      const settings = {
        ...currentUser.user_metadata?.yenda_pay_settings,
        business_name: String(values.get("business_name") || "").trim(),
        support_email: String(values.get("support_email") || "").trim(),
        phone: String(values.get("phone") || "").trim(),
        accepted_currencies,
        notifications,
      };
      const { data: profileResult, error: profileError } = await supabase.functions.invoke("merchant-api", { body:{action:"save-merchant-profile",username:String(values.get("username")||""),business_name:settings.business_name} });
      if (profileError) throw profileError;
      if (profileResult?.error) throw new Error(profileResult.error);
      workspaceData.merchant_profile = profileResult.profile;
      const { data, error } = await supabase.auth.updateUser({ data: { ...(currentUser.user_metadata || {}), yenda_pay_settings: settings } });
      if (error) throw error;
      setSignedIn(data.user);
      renderExtraView();
      showToast("Business profile and preferences saved", true);
    } else if (form.id === "profileForm") {
      const { data, error } = await supabase.auth.updateUser({ data: { ...(currentUser.user_metadata || {}), full_name: String(values.get("full_name") || "").trim() } });
      if (error) throw error;
      setSignedIn(data.user);
      renderExtraView();
      showToast("Display name saved", true);
    }
  } catch (error) {
    showToast(await readableError(error));
  }
});

document.querySelector("#extraView").addEventListener("change", (event) => {
  const amountMode = event.target.closest('select[name="amount_mode"]');
  if (amountMode) {
    if (amountMode.value === "customer" && amountMode.form.elements.namedItem("product_id").value) {
      amountMode.value = "fixed";
      showToast("Payer-entered amounts are for Custom payment links. Clear the product selection first.");
    }
    syncPaymentLinkAmountMode(amountMode.form);
    return;
  }
  const productSelect = event.target.closest('select[name="product_id"]');
  if (!productSelect) return;
  const form = productSelect.form;
  const option = productSelect.selectedOptions[0];
  if (!productSelect.value) return;
  const product = workspaceData.products.find((item) => item.id === productSelect.value);
  if (!product) return;
  form.elements.namedItem("amount_mode").value = "fixed";
  syncPaymentLinkAmountMode(form);
  form.elements.namedItem("label").value = product.name;
  form.elements.namedItem("amount").value = Number(product.price).toString();
  form.elements.namedItem("currency").value = product.currency;
  if (product.billing_type === "recurring" && !form.elements.namedItem("billing_interval").value) {
    form.elements.namedItem("billing_interval").value = "monthly";
  } else if (product.billing_type === "one_time") {
    form.elements.namedItem("billing_interval").value = "";
  }
});

document.querySelector("#extraView").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  try {
    if (button.dataset.action === "show-payment-qr") {
      const url = button.dataset.url;
      if (!url || !/^https:\/\//i.test(url)) throw new Error("This payment QR link is not valid.");
      const qrModule = await import("https://esm.sh/qrcode@1.5.4");
      const qr = qrModule.default || qrModule;
      const imageUrl = await qr.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 400, color: { dark: "#112b49", light: "#ffffff" } });
      const label = button.dataset.label || "Yenda Pay payment";
      const fileName = `yenda-pay-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "payment"}-qr.png`;
      const dialog = document.createElement("dialog");
      dialog.className = "qr-dialog";
      dialog.innerHTML = `<form method="dialog"><button class="qr-close" aria-label="Close">×</button></form><h2>${escapeHtml(label)} QR code</h2><p>Share this image so customers can scan it and open your Yenda Pay page.</p><img class="qr-image" src="${imageUrl}" alt="QR code for ${escapeHtml(label)}"><div class="qr-dialog-actions"><a class="button button-primary" href="${imageUrl}" download="${escapeHtml(fileName)}">Download QR image</a><button type="button" class="button button-secondary" data-qr-copy>Copy QR image</button><button type="button" class="button button-secondary" data-qr-share>Share QR image</button></div><small>Payment details are completed securely on Yenda Pay checkout.</small>`;
      document.body.append(dialog);
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      dialog.showModal();
      const shareButton = dialog.querySelector("[data-qr-share]");
      if (!navigator.share || !navigator.canShare) shareButton.hidden = true;
      const copyButton = dialog.querySelector("[data-qr-copy]");
      if (!navigator.clipboard?.write || !window.ClipboardItem) copyButton.hidden = true;
      copyButton.addEventListener("click", async () => {
        try {
          const blob = await (await fetch(imageUrl)).blob();
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          showToast("QR image copied. Paste it into your message.", true);
        } catch {
          showToast("Could not copy the image. Download it to attach to your message.");
        }
      });
      shareButton.addEventListener("click", async () => {
        try {
          const blob = await (await fetch(imageUrl)).blob();
          const file = new File([blob], fileName, { type: "image/png" });
          if (!navigator.canShare({ files: [file] })) return showToast("Download the QR image, then attach it in your messaging app.");
          await navigator.share({ files: [file], title: `${label} · Yenda Pay`, text: "Scan to pay securely with Yenda Pay." });
        } catch (error) {
          if (error?.name !== "AbortError") showToast("Sharing was unavailable. Download the QR image instead.");
        }
      });
    } else if (button.dataset.action === "copy-link") {
      await navigator.clipboard.writeText(checkoutUrl(button.dataset.slug));
      showToast("Hosted checkout URL copied", true);
    } else if (button.dataset.action === "connector-filter") {
      window.connectorCategory = button.dataset.category;
      renderExtraView();
    } else if (button.dataset.action === "copy-env-keys") {
      const environment = button.dataset.environment;
      const keys = environment === "both" ? window.issuedAppKeys?.[button.dataset.id]?.universal : window.issuedAppKeys?.[button.dataset.id]?.[environment];
      if (!keys) return showToast("Secrets are shown only once after they are issued.");
      await navigator.clipboard.writeText(`Publishable: ${keys.publishable}\nSecret: ${keys.secret}`);
      showToast("API key pair copied", true);
    } else if (button.dataset.action === "create-account-keys") {
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"create-account-keys"} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      window.issuedAppKeys = {...(window.issuedAppKeys||{}),[data.app.id]:{universal:data.test,test:data.test,live:data.live}};
      await loadWorkspaceData();
      renderExtraView();
      showToast("Your account-specific API keys work in Sandbox and Live. Copy the secret now.",true);
    } else if (button.dataset.action === "rotate-api-keys") {
      const appId = button.dataset.id;
      const hasActiveKeys = workspaceData.api_keys.some((key) => key.app_id === appId && !key.revoked_at);
      if (hasActiveKeys && !window.confirm("Replace API keys? This immediately disables the old pair in Sandbox and Live. Update your integration with the new pair.")) return;
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"rotate-api-keys",app_id:appId} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      window.issuedAppKeys = {...(window.issuedAppKeys||{}),[appId]:{universal:{publishable:data.publishable,secret:data.secret}}};
      await loadWorkspaceData();
      renderExtraView();
      showToast(`API keys ${hasActiveKeys ? "replaced" : "generated"} for Sandbox and Live. Copy the secret now.`,true);
    } else if (button.dataset.action === "delete-api-keys") {
      const appId = button.dataset.id;
      if (!window.confirm("Delete these API keys? They will stop working immediately in both Sandbox and Live. You can generate a new pair later.")) return;
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"delete-api-keys",app_id:appId} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      delete window.issuedAppKeys?.[appId];
      await loadWorkspaceData();
      renderExtraView();
      showToast("API keys deleted and revoked",true);
    } else if (button.dataset.action === "copy-webhook-secret") {
      if (!window.newWebhookSecret) return;
      await navigator.clipboard.writeText(window.newWebhookSecret);
      showToast("Webhook signing secret copied", true);
    } else if (button.dataset.action === "retry-webhooks") {
      const {data,error} = await supabase.functions.invoke("merchant-api",{body:{action:"retry-webhook-deliveries"}});
      if(error) throw error;
      if(data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast(`Webhook retries delivered ${data.delivered} of ${data.attempted}`,data.delivered>0);
    } else if (button.dataset.action === "toggle-link") {
      const link = workspaceData.payment_links.find((item) => item.id === button.dataset.id);
      if (!link) return;
      const status = link.status === "active" ? "inactive" : "active";
      const { data, error } = await supabase.functions.invoke("merchant-api", { body:{action:"update-payment-link",id:link.id,status} });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast("Payment link status updated on the server", true);
    } else if (button.dataset.action === "test-webhook") {
      const {data,error} = await supabase.functions.invoke("merchant-api",{body:{action:"test-webhook-endpoint",endpoint_id:button.dataset.id}});
      if(error) throw error;
      if(data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast(data.delivered ? `Test webhook delivered (HTTP ${data.status})` : `Test webhook returned HTTP ${data.status}`,data.delivered);
    } else if (button.dataset.action === "toggle-webhook") {
      const enabled = button.dataset.enabled !== "true";
      const {data,error} = await supabase.functions.invoke("merchant-api",{body:{action:"set-webhook-endpoint",endpoint_id:button.dataset.id,enabled}});
      if(error) throw error;
      if(data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast(enabled ? "Webhook endpoint enabled" : "Webhook endpoint paused",true);
    } else if (button.dataset.action === "delete-webhook") {
      if(!window.confirm("Delete this webhook endpoint and its delivery history?")) return;
      const {data,error} = await supabase.functions.invoke("merchant-api",{body:{action:"delete-webhook-endpoint",endpoint_id:button.dataset.id}});
      if(error) throw error;
      if(data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast("Webhook endpoint deleted",true);
    } else if (button.dataset.action === "cancel-subscription") {
      if(!window.confirm("Cancel this subscription with PayPal? The customer will not be billed again.")) return;
      const {data,error} = await supabase.functions.invoke("merchant-api",{body:{action:"cancel-subscription",subscription_id:button.dataset.id}});
      if(error) throw error;
      if(data?.error) throw new Error(data.error);
      await loadWorkspaceData();
      showToast("Subscription cancellation confirmed by PayPal",true);
    } else if (button.dataset.action === "toggle-connector") {
      showToast("Connect this provider with its credentials to enable checkout.");
    } else if (button.dataset.action === "setting-toggle") {
      const defaults = currentUser?.user_metadata?.yenda_pay_settings?.notifications || { email: true, sms: false };
      const current = window.settingsToggles?.[button.dataset.key] ?? defaults[button.dataset.key];
      window.settingsToggles = { ...(window.settingsToggles || {}), [button.dataset.key]: !current };
      renderExtraView();
    } else if (button.dataset.action === "sign-out") {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      payments = [];
      workspaceData = { products: [], payment_links: [], connectors: [], subscriptions: [], invoices: [], developer_apps: [], api_keys: [], webhook_endpoints: [], webhook_deliveries: [] };
      setSignedIn(null);
    }
  } catch (error) {
    showToast(await readableError(error));
  }
});

supabase.auth.onAuthStateChange((_event, session) => {
  setSignedIn(session?.user || null);
  if (session?.user) setTimeout(() => loadPayments(), 0);
  else {
    payments = [];
    workspaceData = { products: [], payment_links: [], connectors: [], subscriptions: [], invoices: [], developer_apps: [], api_keys: [], webhook_endpoints: [], webhook_deliveries: [] };
  }
});

setSignedIn(null);
window.__YENDA_APP_READY__ = true;
window.dispatchEvent(new Event("yenda-app-ready"));
const requestedView = location.hash.slice(1);
setView(viewDetails[requestedView] ? requestedView : "overview");
try {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  setSignedIn(session?.user || null);
  if (session?.user) await loadPayments();
} catch (error) {
  setSignedIn(null);
  showToast(error.message || "Could not restore your session. Please sign in again.");
}

}
