import { verifyPaidSession } from "./_lib/stripe.js";

export async function POST(request) {
  let sessionId;
  try {
    const body = await request.json();
    sessionId = body?.sessionId;
  } catch {
    return Response.json({ unlocked: false, reason: "bad_request" }, { status: 400 });
  }
  try {
    const result = await verifyPaidSession({ sessionId, env: process.env });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ unlocked: false, reason: "stripe_unavailable", retry: true }, { status: 502 });
  }
}
