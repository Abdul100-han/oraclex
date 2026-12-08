import { type NextRequest, connection } from "next/server";

import { errorResponse, ID_PATTERN, json } from "@/lib/server/http";
import { findMarket, resolutionView } from "@/lib/server/resolution-service";

/** GET /api/resolution/:id — rules, evidence, checks, lifecycle stage, settlement signature. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/resolution/[id]">) {
  await connection();
  const { id } = await ctx.params;
  if (!ID_PATTERN.test(id)) return json({ ok: false, error: "invalid_id" }, 400);
  try {
    const entry = findMarket(id);
    if (!entry) return json({ ok: false, error: "not_found" }, 404);
    return json({ ok: true, resolution: resolutionView(entry) });
  } catch (e) {
    return errorResponse(e);
  }
}
