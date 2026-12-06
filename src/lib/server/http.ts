import "server-only";

import { DevnetOnlyError } from "@/config/network";

/** JSON response; no caching by intermediaries (live chain data). */
export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Map errors to safe JSON (no stack traces, no env values). */
export function errorResponse(e: unknown): Response {
  if (e instanceof DevnetOnlyError) return json({ ok: false, error: "misconfigured", detail: e.message }, 500);
  const msg = e instanceof Error ? e.message : String(e);
  const rateLimited = /429|Too Many Requests/i.test(msg);
  return json(
    { ok: false, error: rateLimited ? "rpc_rate_limited" : "upstream_error", detail: msg.split("\n")[0].slice(0, 300) },
    rateLimited ? 503 : 502,
  );
}
