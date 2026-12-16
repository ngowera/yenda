(() => {
  const config = window.__FLOWPAY_SUPABASE__;
  if (!config?.url || !config?.publishableKey) return;

  const parts = window.location.pathname.split("/").filter(Boolean);
  const validUsername = (value) => /^[a-z0-9][a-z0-9-]{2,29}$/.test(value || "");
  const validSlug = (value) => /^[a-z0-9]{8,32}$/.test(value || "");
  const isMerchantPage = parts.length === 1 && validUsername(parts[0]);
  const isPaymentPage = parts.length === 2 && validUsername(parts[0]) && validSlug(parts[1]);
  const query = new URLSearchParams(window.location.search);
  const resultType = query.get("checkout");
  const checkoutError = query.get("checkout_error");
  if (!isMerchantPage && !isPaymentPage && !resultType) return;

  document.documentElement.lang = "en";
  document.title = "Secure checkout · Yenda Pay";
  document.body.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = `
    *{box-sizing:border-box}body{margin:0;min-height:100vh;padding:32px 18px;background:radial-gradient(circle at 50% 0,#e8efff 0,transparent 38%),#f5f7fb;color:#182335;font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:grid;place-items:center}
    .checkout-shell{width:min(100%,480px)}.brand{display:flex;align-items:center;gap:10px;margin:0 auto 20px;max-width:440px;font-weight:800;letter-spacing:-.02em}.brand-mark{width:36px;height:36px;border-radius:10px;background:#5363e9;color:white;display:grid;place-items:center;font-size:18px}.brand-copy small{display:block;color:#778197;font-size:10px;letter-spacing:.1em;font-weight:700}.card{background:#fff;border:1px solid #e3e8ef;border-radius:18px;padding:28px;box-shadow:0 18px 55px #15254712}.secure{color:#5363e9;font-size:12px;font-weight:700}.eyebrow{margin:0 0 6px;color:#778197;font-size:11px;font-weight:700;letter-spacing:.09em;text-transform:uppercase}h1{margin:4px 0 8px;font-size:26px;line-height:1.2;letter-spacing:-.04em}p{margin:8px 0;color:#64748b}.price{font-size:28px;font-weight:800;color:#11243a;margin:18px 0 6px}.mode{font-size:12px;color:#64748b}.field{display:grid;gap:6px;margin:15px 0;color:#34445c;font-size:13px;font-weight:650}input,select{width:100%;border:1px solid #cbd5e1;border-radius:9px;padding:12px 13px;background:#fff;color:#182335;font:inherit}input:focus,select:focus{outline:3px solid #5363e933;border-color:#5363e9}.button{width:100%;border:0;border-radius:9px;padding:13px 16px;background:#5363e9;color:white;font:700 14px system-ui;cursor:pointer;margin-top:8px}.button:disabled{opacity:.65;cursor:wait}.hint{margin:18px 0 0;padding-top:14px;border-top:1px solid #edf0f5;font-size:12px}.merchant-link{display:flex;justify-content:space-between;gap:16px;padding:15px 0;border-top:1px solid #edf0f5;color:inherit;text-decoration:none}.merchant-link:hover{color:#4352d4}.merchant-link small{display:block;color:#778197;margin-top:3px}.merchant-link b{white-space:nowrap;font-size:13px}.status-mark{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:#e8f7f0;color:#12845d;font-size:24px;font-weight:800;margin-bottom:18px}.status-error{background:#fff4e6;color:#9b5d00}.loader{width:28px;height:28px;margin:18px 0;border:3px solid #e5e9f1;border-top-color:#5363e9;border-radius:50%;animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}.footer{text-align:center;font-size:11px;color:#8994a7;margin:16px 0}@media(max-width:520px){body{padding:20px 14px}.card{padding:23px 20px}h1{font-size:23px}.merchant-link{flex-direction:column;gap:3px}}
  `;
  document.head.append(style);
  const shell = document.createElement("main");
  shell.className = "checkout-shell";
  document.body.append(shell);

  const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const formatMoney = (amount, currency) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(amount));
  const render = (content) => {
    shell.innerHTML = `<div class="brand"><span class="brand-mark">Y</span><span class="brand-copy">Yenda Pay<small>SECURE CHECKOUT</small></span></div><section class="card">${content}</section><p class="footer">Payments are processed securely by the selected provider.</p>`;
  };
  const endpoint = new URL(`${config.url}/functions/v1/checkout`);
  const load = async (params) => {
    const url = new URL(endpoint);
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
    const response = await fetch(url, { headers: { apikey: config.publishableKey, Accept: "application/json" }, cache: "no-store" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || data.message || "Could not load this checkout page.");
    return data;
  };

  async function renderMerchantPage() {
    render('<div class="loader" aria-label="Loading"></div><p>Loading payment options…</p>');
    const data = await load({ action: "checkout-info", username: parts[0] });
    const name = escapeHtml(data.merchant?.business_name || data.merchant?.username || "Merchant");
    const links = data.links || [];
    const list = links.length ? links.map((link) => {
      const label = escapeHtml(link.label || "Payment");
      const amount = link.amount_mode === "customer" ? "Choose amount" : formatMoney(link.amount, link.currency);
      const description = link.billing_interval ? `Subscription · ${escapeHtml(link.billing_interval)}` : link.amount_mode === "customer" ? "Choose your amount" : "One-time payment";
      return `<a class="merchant-link" href="/${encodeURIComponent(parts[0])}/${encodeURIComponent(link.slug)}"><span><strong>${label}</strong><small>${description}</small></span><b>${escapeHtml(amount)}</b></a>`;
    }).join("") : "<p>This merchant has no active payment links yet.</p>";
    render(`<p class="eyebrow">PAYMENT PAGE</p><h1>${name}</h1><p>Choose an item to continue to secure checkout.</p><div>${list}</div>`);
  }

  async function renderPaymentPage() {
    render('<div class="loader" aria-label="Loading"></div><p>Preparing secure checkout…</p>');
    const data = await load({ action: "checkout-info", username: parts[0], slug: parts[1] });
    const merchantName = escapeHtml(data.merchant?.business_name || data.merchant?.username || "Merchant");
    const link = data.link;
    const fixed = link.amount_mode !== "customer";
    const amountLabel = fixed ? formatMoney(link.amount, link.currency) : `Enter the amount you want to pay in ${escapeHtml(link.currency)}`;
    const interval = link.billing_interval ? ` / ${link.billing_interval === "monthly" ? "month" : "year"}` : "";
    const providers = (data.providers || []).map((provider) => `<option value="${escapeHtml(provider)}">${provider === "paypal" ? (link.billing_interval ? "PayPal subscription" : "PayPal") : "PayChangu"}</option>`).join("");
    const amountField = fixed ? "" : `<label class="field">Amount (${escapeHtml(link.currency)})<input name="amount" type="number" inputmode="decimal" min="0.01" max="1000000" step="${link.currency === "MWK" ? "1" : "0.01"}" required placeholder="Enter amount"></label>`;
    const action = `${config.url}/functions/v1/checkout?action=create-order`;
    render(`${checkoutError ? `<p class="status-error" style="padding:10px 12px;border-radius:8px">${escapeHtml(checkoutError)}</p>` : ""}<p class="eyebrow">PAYMENT TO ${merchantName}</p><h1>${link.billing_interval ? "Subscribe to " : "Pay "}${escapeHtml(link.label)}</h1><div class="price">${escapeHtml(amountLabel)}${fixed ? escapeHtml(interval) : ""}</div><p class="mode">${link.environment === "test" ? "Sandbox" : "Live"} checkout</p><form method="post" action="${escapeHtml(action)}"><input type="hidden" name="slug" value="${escapeHtml(parts[1])}"><input type="hidden" name="username" value="${escapeHtml(parts[0])}">${providers ? `<label class="field">Payment method<select name="provider">${providers}</select></label>` : ""}${amountField}<label class="field">Your name<input name="name" autocomplete="name" required maxlength="120" placeholder="Full name"></label><label class="field">Email for your receipt<input name="email" type="email" autocomplete="email" required maxlength="254" placeholder="you@example.com"></label><button class="button" type="submit">${link.billing_interval ? "Continue to subscribe" : "Continue to payment"}</button></form><p class="hint">Your payment details are entered on the provider’s secure checkout. Yenda Pay does not handle card numbers.</p>`);
  }

  async function renderResult() {
    render('<div class="loader" aria-label="Checking payment"></div><p>Verifying your payment securely…</p>');
    const params = { action: "checkout-result", result: resultType };
    for (const key of ["session_id", "token", "subscription_id", "tx_ref"]) params[key] = query.get(key) || "";
    try {
      const data = await load(params);
      const ok = data.status === "complete";
      render(`<div class="status-mark ${ok ? "" : data.status === "cancelled" ? "status-error" : "status-error"}">${ok ? "✓" : data.status === "cancelled" ? "×" : "!"}</div><p class="eyebrow">${ok ? "PAYMENT CONFIRMED" : data.status === "cancelled" ? "CHECKOUT CANCELLED" : "PAYMENT NOT CONFIRMED"}</p><h1>${escapeHtml(data.title || "Payment status")}</h1><p>${escapeHtml(data.message || "Please contact the seller if you need help.")}</p><a class="button" style="display:block;text-align:center;text-decoration:none" href="/">Return to Yenda Pay</a>`);
    } catch (error) {
      render(`<div class="status-mark status-error">!</div><p class="eyebrow">PAYMENT STATUS</p><h1>Could not verify yet</h1><p>${escapeHtml(error.message)}</p><p class="hint">Do not retry a payment until you have checked with the seller.</p>`);
    }
  }

  if (checkoutError && !resultType && !isPaymentPage && !isMerchantPage) {
    render(`<div class="status-mark status-error">!</div><p class="eyebrow">CHECKOUT UNAVAILABLE</p><h1>We could not start payment</h1><p>${escapeHtml(checkoutError)}</p><p class="hint">Please return to the payment link and try again.</p>`);
    return;
  }

  render("<div class=\"loader\" aria-label=\"Loading\"></div><p>Loading secure checkout…</p>");
  const task = resultType ? renderResult() : isPaymentPage ? renderPaymentPage() : renderMerchantPage();
  task.catch((error) => render(`<div class="status-mark status-error">!</div><p class="eyebrow">CHECKOUT UNAVAILABLE</p><h1>We could not load this page</h1><p>${escapeHtml(error.message)}</p><p class="hint">Please check the link or contact the seller.</p>`));
})();
