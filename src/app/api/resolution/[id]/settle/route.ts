import type { NextRequest } from "next/server";

import { checkAdmin } from "@/lib/server/admin-auth";
import { errorResponse, ID_PATTERN, json } from "@/lib/server/http";
import { findMarket, resolutionView, settle } from "@/lib/server/resolution-service";

/**
 * POST /api/resolution/:id/settle — requires ADMIN_API_SECRET (x-admin-secret).
 * Settles ONLY from stored oracle_evidence_verified evidence; any request body
 * (e.g. a "winningSide") is ignored by design.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/resolution/[id]/settle">) {
  const auth = checkAdmin(req, true);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const { id } = await ctx.params;
  if (!ID_PATTERN.test(id)) return json({ ok: false, error: "invalid_id" }, 400);
  try {
    const entry = findMarket(id);
    if (!entry) return json({ ok: false, error: "not_found" }, 404);
    const r = await settle(entry);
    return json({ ok: true, stage: r.stage, side: r.side, signature: r.signature, reconciled: r.reconciled, resolution: resolutionView(entry) });
  } catch (e) {
    return errorResponse(e);
  }
}
