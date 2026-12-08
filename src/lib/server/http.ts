import "server-only";

import { DevnetOnlyError } from "@/config/network";
import { SecurityConfigError } from "@/config/security";
import { ResolutionLockedError, SettlementError } from "@/lib/predict/settlement";

/** JSON response; no caching by intermediaries (live chain data). */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

const SETTLEMENT_STATUS: Record<SettlementError["code"], number> = {
  not_ready: 409,
  already_settled: 409,
  market_not_expired: 409,
  tamper: 500,
  not_authority: 500,
  onchain_mismatch: 500,
  tx_failed: 502,
};

/** Map errors to safe JSON (no stack traces, no env values, no key material). */
export function errorResponse(e: unknown): Response {
  if (e instanceof DevnetOnlyError) return json({ ok: false, error: "misconfigured", detail: e.message }, 500);
  if (e instanceof SecurityConfigError) return json({ ok: false, error: "authority_unavailable", detail: e.message }, 503);
  if (e instanceof ResolutionLockedError) return json({ ok: false, error: "in_progress", detail: e.message }, 409);
  if (e instanceof SettlementError) {
    return json({ ok: false, error: e.code, retryable: e.retryable, detail: e.message }, SETTLEMENT_STATUS[e.code]);
  }
  const msg = e instanceof Error ? e.message : String(e);
  const rateLimited = /429|Too Many Requests/i.test(msg);
  return json(
    { ok: false, error: rateLimited ? "rpc_rate_limited" : "upstream_error", detail: msg.split("\n")[0].slice(0, 300) },
    rateLimited ? 503 : 502,
  );
}

/** Best-effort client IP for rate limiting (never persisted). */
export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

export const ID_PATTERN = /^(\d{1,20}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
