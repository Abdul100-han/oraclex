import type { NextRequest } from "next/server";

import { GasRequestSchema, grantGas } from "@/lib/server/gas-faucet";
import { clientIp, errorResponse, json } from "@/lib/server/http";

/**
 * POST /api/faucet/gas  { "pubkey": "<devnet burner public key>" }
 * One-time 0.005 SOL fee top-up from the Builder Authority. Never accepts secrets.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
  const parsed = GasRequestSchema.safeParse(body);
  if (!parsed.success) return json({ ok: false, error: "invalid_body", detail: 'expected { "pubkey": "<base58>" } only' }, 400);
  try {
    const r = await grantGas(parsed.data.pubkey, clientIp(req));
    return json(r, r.ok ? 200 : r.status);
  } catch (e) {
    return errorResponse(e);
  }
}
