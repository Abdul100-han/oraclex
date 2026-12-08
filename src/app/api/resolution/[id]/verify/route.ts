import type { NextRequest } from "next/server";

import { checkAdmin } from "@/lib/server/admin-auth";
import { errorResponse, ID_PATTERN, json } from "@/lib/server/http";
import { findMarket, resolutionView, verifyMarket } from "@/lib/server/resolution-service";

/**
 * POST /api/resolution/:id/verify — capture the live Pyth Receiver account,
 * run the deterministic engine, persist the evidence/attempt.
 * Requires x-admin-secret when ADMIN_API_SECRET is configured. Body is ignored.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/resolution/[id]/verify">) {
  const auth = checkAdmin(req, false);
  if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
  const { id } = await ctx.params;
  if (!ID_PATTERN.test(id)) return json({ ok: false, error: "invalid_id" }, 400);
  try {
    const entry = findMarket(id);
    if (!entry) return json({ ok: false, error: "not_found" }, 404);
    const r = await verifyMarket(entry);
    const status = r.evaluation.rejectionReason === "duplicate_evidence" ? 409 : 200;
    return json(
      {
        ok: r.evaluation.status === "oracle_evidence_verified",
        recorded: r.recorded,
        stage: r.stage,
        evaluation: r.evaluation,
        resolution: resolutionView(entry),
      },
      status,
    );
  } catch (e) {
    return errorResponse(e);
  }
}
