import { type NextRequest, connection } from "next/server";

import { getMarketView } from "@/lib/server/market-service";
import { errorResponse, json } from "@/lib/server/http";

const ID_PATTERN = /^(\d{1,20}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

/** GET /api/markets/:id — `id` = numeric marketId or market PDA (ORACLEX markets only). */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/markets/[id]">) {
  await connection();
  const { id } = await ctx.params;
  if (!ID_PATTERN.test(id)) return json({ ok: false, error: "invalid_id" }, 400);
  try {
    const market = await getMarketView(id);
    if (!market) return json({ ok: false, error: "not_found" }, 404);
    return json({ ok: true, market });
  } catch (e) {
    return errorResponse(e);
  }
}
