import { type NextRequest, connection } from "next/server";

import { clientIp, errorResponse, json } from "@/lib/server/http";
import { getPortfolio, parseWallet } from "@/lib/server/portfolio-service";
import { rateLimit } from "@/lib/server/rate-limit";

/** GET /api/portfolio/:wallet — SOL, mUSDC, YES/NO holdings in ORACLEX markets, claimables, activity. */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/portfolio/[wallet]">) {
  await connection();
  const { wallet } = await ctx.params;
  const owner = parseWallet(wallet);
  if (!owner) return json({ ok: false, error: "invalid_wallet" }, 400);
  const rl = rateLimit("portfolio", clientIp(req), 20, 60_000);
  if (!rl.ok) return Response.json({ ok: false, error: "rate_limited" }, { status: 429, headers: { "retry-after": String(rl.retryAfterSecs), "cache-control": "no-store" } });
  try {
    return json({ ok: true, ...(await getPortfolio(owner)) });
  } catch (e) {
    return errorResponse(e);
  }
}
