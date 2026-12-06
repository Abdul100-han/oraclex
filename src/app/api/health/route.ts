import { connection } from "next/server";

import { getHealth } from "@/lib/server/market-service";
import { errorResponse, json } from "@/lib/server/http";

/** GET /api/health — devnet status, RPC slot, active feeds, indexed ORACLEX market count. */
export async function GET() {
  await connection(); // live data: never prerender (Cache Components)
  try {
    return json(await getHealth());
  } catch (e) {
    return errorResponse(e);
  }
}
