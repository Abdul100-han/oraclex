import { type NextRequest, connection } from "next/server";

import { clientIp, errorResponse, json } from "@/lib/server/http";
import { getTransactionStatus, isSignature } from "@/lib/server/portfolio-service";
import { rateLimit } from "@/lib/server/rate-limit";

/** GET /api/transactions/:signature — devnet RPC signature status (confirmed/finalized/err). */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/transactions/[signature]">) {
  await connection();
  const { signature } = await ctx.params;
  if (!isSignature(signature)) return json({ ok: false, error: "invalid_signature" }, 400);
  const rl = rateLimit("tx", clientIp(req), 60, 60_000);
  if (!rl.ok) return Response.json({ ok: false, error: "rate_limited" }, { status: 429, headers: { "retry-after": String(rl.retryAfterSecs), "cache-control": "no-store" } });
  try {
    const st = await getTransactionStatus(signature);
    return json({ ok: true, ...st }, st.found ? 200 : 404);
  } catch (e) {
    return errorResponse(e);
  }
}
