import "server-only";

/**
 * Small in-memory sliding-window rate limiter (per server instance).
 * Keys are hashed IP + route bucket; nothing is persisted.
 */
const buckets = new Map<string, number[]>();

export function rateLimit(bucket: string, ip: string, max: number, windowMs: number): { ok: true } | { ok: false; retryAfterSecs: number } {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    buckets.set(key, hits);
    return { ok: false, retryAfterSecs: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (!v.some((t) => now - t < windowMs)) buckets.delete(k);
  return { ok: true };
}
