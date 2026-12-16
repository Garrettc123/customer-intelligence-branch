import { paymentConfig } from "./_lib/stripe.js";

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i;

export function GET() {
  const cfg = paymentConfig(process.env);
  const support = process.env.SUPPORT_EMAIL?.trim() ?? "";
  return Response.json(
    {
      paymentsEnabled: cfg.enabled,
      priceLabel: cfg.priceLabel,
      testMode: cfg.enabled && cfg.testMode,
      sellerName: (process.env.SELLER_NAME?.trim() || "Garcar Enterprise LLC").slice(0, 80),
      supportEmail: EMAIL.test(support) ? support : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
