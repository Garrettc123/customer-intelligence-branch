import { createCheckoutSession, publicOrigin } from "./_lib/stripe.js";

export async function POST(request) {
  try {
    const origin = publicOrigin(process.env, request.url);
    const result = await createCheckoutSession({ env: process.env, origin });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.status, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ url: result.url }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Checkout is unavailable right now." }, { status: 500 });
  }
}
