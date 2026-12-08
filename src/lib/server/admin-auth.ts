import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/** Header carrying the admin secret for privileged resolution endpoints. */
export const ADMIN_HEADER = "x-admin-secret";
const MIN_SECRET_LENGTH = 24;

export type AdminCheck = { ok: true } | { ok: false; status: 401 | 503; error: string };

function configuredSecret(): string | null {
  const s = process.env.ADMIN_API_SECRET?.trim();
  return s ? s : null;
}

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * @param required  true → endpoint refuses to run unless ADMIN_API_SECRET is configured (settle);
 *                  false → enforced only when configured (verify).
 */
export function checkAdmin(req: Request, required: boolean): AdminCheck {
  const secret = configuredSecret();
  if (!secret) {
    return required ? { ok: false, status: 503, error: "admin_secret_not_configured" } : { ok: true };
  }
  if (secret.length < MIN_SECRET_LENGTH) return { ok: false, status: 503, error: "admin_secret_too_short" };
  const given = req.headers.get(ADMIN_HEADER) ?? "";
  // Compare fixed-length digests in constant time (no length leak, no early exit).
  return timingSafeEqual(digest(given), digest(secret)) ? { ok: true } : { ok: false, status: 401, error: "unauthorized" };
}
