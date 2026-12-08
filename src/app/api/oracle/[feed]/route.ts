import { type NextRequest, connection } from "next/server";

import { FEED_KEYS, FEEDS, type FeedKey } from "@/config/feeds";
import { errorResponse, json } from "@/lib/server/http";
import { oracleTelemetry } from "@/lib/server/resolution-service";

/** Accepts SOL_USD, sol-usd, SOL-USD, solusd (case-insensitive). */
function parseFeed(raw: string): FeedKey | null {
  const norm = raw.toUpperCase().replace(/[^A-Z]/g, "");
  return FEED_KEYS.find((k) => k.replace("_", "") === norm) ?? null;
}

/** GET /api/oracle/:feed — live Pyth devnet Receiver account telemetry + validation preview. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/oracle/[feed]">) {
  await connection();
  const { feed } = await ctx.params;
  const key = parseFeed(feed);
  if (!key) return json({ ok: false, error: "unknown_feed", supported: FEED_KEYS }, 404);
  try {
    return json({ ok: true, ...(await oracleTelemetry(FEEDS[key])) });
  } catch (e) {
    return errorResponse(e);
  }
}
