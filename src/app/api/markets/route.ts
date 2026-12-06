import { connection } from "next/server";

import { getMarketViews } from "@/lib/server/market-service";
import { errorResponse, json } from "@/lib/server/http";

/** GET /api/markets — registry rules merged with live on-chain PREDICT state. */
export async function GET() {
  await connection(); // live data: never prerender (Cache Components)
  try {
    const markets = await getMarketViews();
    return json({ ok: true, count: markets.length, markets });
  } catch (e) {
    return errorResponse(e);
  }
}
