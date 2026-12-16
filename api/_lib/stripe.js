/**
 * Minimal Stripe Checkout integration over REST. Server-only.
 * Never receives, logs or forwards any lead data: the CSV stays in the browser.
 */

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

export function paymentConfig(env) {
  const key = env.STRIPE_SECRET_KEY?.trim() ?? "";
  const price = env.STRIPE_PRICE_ID?.trim() ?? "";
  const enabled = /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(key) && /^price_[A-Za-z0-9]{6,}$/.test(price);
  return {
    enabled,
    key,
    price,
    priceLabel: (env.PRICE_LABEL?.trim() || "$29").slice(0, 24),
    testMode: key.includes("_test_"),
    apiBase: stripeApiBase(env),
  };
}

function stripeApiBase(env) {
  const raw = env.STRIPE_API_BASE?.trim();
  if (!raw) return "https://api.stripe.com";
  // Override exists only for local mocks; never allow arbitrary remote hosts.
  const url = new URL(raw);
  if (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)) return url.origin;
  throw new Error("STRIPE_API_BASE may only point at a local mock");
}

/** Pick the public origin for redirect URLs. Prefer explicit config. */
export function publicOrigin(env, requestUrl) {
  const configured = env.PUBLIC_ORIGIN?.trim();
  if (configured) {
    const u = new URL(configured);
    if (u.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(u.hostname)) {
      throw new Error("PUBLIC_ORIGIN must be https");
    }
    return u.origin;
  }
  return new URL(requestUrl).origin;
}

export async function createCheckoutSession({ env, origin, fetchImpl = fetch }) {
  const cfg = paymentConfig(env);
  if (!cfg.enabled) return { ok: false, status: 503, error: "Payments are not configured yet." };
  const body = new URLSearchParams({
    mode: "payment",
    "line_items[0][price]": cfg.price,
    "line_items[0][quantity]": "1",
    success_url: `${origin}/?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?checkout=canceled`,
    submit_type: "pay",
    "metadata[product]": "callback_clock_full_report",
  });
  const res = await fetchImpl(`${cfg.apiBase}/v1/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.key}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return { ok: false, status: 502, error: "Checkout could not be started. Please try again." };
  const data = await res.json();
  if (typeof data.url !== "string" || !data.url.startsWith("https://")) {
    return { ok: false, status: 502, error: "Checkout returned an unexpected response." };
  }
  return { ok: true, url: data.url };
}

/** True only for a completed, paid, unrefunded session for our exact price. */
export async function verifyPaidSession({ sessionId, env, fetchImpl = fetch }) {
  const cfg = paymentConfig(env);
  if (!cfg.enabled) return { unlocked: false, reason: "not_configured" };
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
    return { unlocked: false, reason: "invalid_session" };
  }
  const qs = new URLSearchParams();
  qs.append("expand[]", "line_items");
  qs.append("expand[]", "payment_intent.latest_charge");
  const res = await fetchImpl(`${cfg.apiBase}/v1/checkout/sessions/${sessionId}?${qs}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${cfg.key}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return { unlocked: false, reason: "not_found" };
  if (!res.ok) return { unlocked: false, reason: "stripe_unavailable", retry: true };
  const s = await res.json();
  if (s.status !== "complete" || s.payment_status !== "paid") return { unlocked: false, reason: "unpaid" };
  const items = s.line_items?.data ?? [];
  if (!items.some((li) => li?.price?.id === cfg.price)) return { unlocked: false, reason: "wrong_product" };
  const charge = s.payment_intent?.latest_charge;
  if (charge && typeof charge === "object" && (charge.refunded === true || charge.disputed === true)) {
    return { unlocked: false, reason: "refunded" };
  }
  return { unlocked: true };
}
