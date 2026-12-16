import assert from "node:assert/strict";
import test from "node:test";
import { paymentConfig, publicOrigin, createCheckoutSession, verifyPaidSession } from "../api/_lib/stripe.js";

const ENV = { STRIPE_SECRET_KEY: "sk_test_" + "a".repeat(24), STRIPE_PRICE_ID: "price_ABC123xyz" };
const SID = "cs_test_" + "b".repeat(40);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const paid = (over = {}) => ({
  status: "complete", payment_status: "paid",
  line_items: { data: [{ price: { id: "price_ABC123xyz" } }] },
  payment_intent: { latest_charge: { refunded: false, disputed: false } }, ...over,
});

test("payments stay disabled unless both key and price look valid", () => {
  assert.equal(paymentConfig({}).enabled, false);
  assert.equal(paymentConfig({ ...ENV, STRIPE_PRICE_ID: "nope" }).enabled, false);
  assert.equal(paymentConfig({ ...ENV, STRIPE_SECRET_KEY: "pk_live_abcdefghijklmnop" }).enabled, false);
  assert.equal(paymentConfig(ENV).enabled, true);
  assert.equal(paymentConfig(ENV).testMode, true);
  assert.throws(() => paymentConfig({ ...ENV, STRIPE_API_BASE: "https://evil.example.com" }));
});

test("origin prefers https PUBLIC_ORIGIN and rejects plain http hosts", () => {
  assert.equal(publicOrigin({ PUBLIC_ORIGIN: "https://callbackclock.com/x" }, "https://other.app/api"), "https://callbackclock.com");
  assert.equal(publicOrigin({}, "https://cc.vercel.app/api/checkout"), "https://cc.vercel.app");
  assert.throws(() => publicOrigin({ PUBLIC_ORIGIN: "http://callbackclock.com" }, "https://x"));
});

test("checkout creates one payment-mode session for the configured price only", async () => {
  const calls = [];
  const r = await createCheckoutSession({ env: ENV, origin: "https://cc.example.org", fetchImpl: async (url, init) => {
    calls.push({ url, init }); return json({ url: "https://checkout.stripe.com/c/pay/cs_test_x" });
  } });
  assert.deepEqual(r, { ok: true, url: "https://checkout.stripe.com/c/pay/cs_test_x" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.stripe.com/v1/checkout/sessions");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get("mode"), "payment");
  assert.equal(body.get("line_items[0][price]"), "price_ABC123xyz");
  assert.equal(body.get("line_items[0][quantity]"), "1");
  assert.equal(body.get("success_url"), "https://cc.example.org/?session_id={CHECKOUT_SESSION_ID}");
  assert.equal(calls[0].init.headers.Authorization, "Bearer " + ENV.STRIPE_SECRET_KEY);
  assert.equal((await createCheckoutSession({ env: {}, origin: "https://x" })).status, 503);
  assert.equal((await createCheckoutSession({ env: ENV, origin: "https://x", fetchImpl: async () => json({}, 400) })).ok, false);
});

test("unlock only for a complete, paid, unrefunded session of our price", async () => {
  const check = (session, status = 200, sessionId = SID) => verifyPaidSession({ sessionId, env: ENV, fetchImpl: async (url) => {
    assert.match(url, /\/v1\/checkout\/sessions\/cs_test_b+\?expand%5B%5D=line_items&expand%5B%5D=payment_intent.latest_charge$/);
    return json(session, status);
  } });
  assert.deepEqual(await check(paid()), { unlocked: true });
  assert.equal((await check(paid({ payment_status: "unpaid" }))).unlocked, false);
  assert.equal((await check(paid({ status: "open" }))).unlocked, false);
  assert.equal((await check(paid({ line_items: { data: [{ price: { id: "price_OTHER1" } }] } }))).reason, "wrong_product");
  assert.equal((await check(paid({ payment_intent: { latest_charge: { refunded: true } } }))).reason, "refunded");
  assert.equal((await check(paid({ payment_intent: { latest_charge: { disputed: true } } }))).reason, "refunded");
  assert.equal((await check({}, 404)).reason, "not_found");
  const down = await check({}, 500);
  assert.equal(down.unlocked, false); assert.equal(down.retry, true);
});

test("malformed session ids never reach Stripe", async () => {
  let called = false;
  for (const bad of [undefined, "", "cs_test_short", "cs_test_../../v1/charges", "pi_" + "a".repeat(30), SID + "?x=1"]) {
    const r = await verifyPaidSession({ sessionId: bad, env: ENV, fetchImpl: async () => { called = true; return json(paid()); } });
    assert.equal(r.unlocked, false);
  }
  assert.equal(called, false);
});
