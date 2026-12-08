/**
 * Deterministic, pure validation primitives for Pyth evidence.
 *
 * RULE: every decision here uses BigInt fixed-point integer math. No JS
 * `number` arithmetic, no floats, no Date.now() — all inputs are explicit.
 */

export type ComparatorUpper = "GT" | "GTE" | "LT" | "LTE";
export type ComparatorInput = ComparatorUpper | Lowercase<ComparatorUpper>;

export function normalizeComparator(c: ComparatorInput): ComparatorUpper {
  const u = c.toUpperCase();
  if (u === "GT" || u === "GTE" || u === "LT" || u === "LTE") return u;
  throw new RangeError(`unknown comparator ${String(c)}`);
}

const pow10 = (n: bigint): bigint => {
  if (n < 0n) throw new RangeError("negative power");
  let r = 1n;
  for (let i = 0n; i < n; i++) r *= 10n;
  return r;
};

/**
 * Compare two fixed-point values `a × 10^ea` and `b × 10^eb` exactly.
 * Aligns to the smaller exponent by scaling the other mantissa up by a power of ten.
 * Returns -1 | 0 | 1.
 */
export function compareFixed(a: bigint, ea: number, b: bigint, eb: number): -1 | 0 | 1 {
  if (!Number.isInteger(ea) || !Number.isInteger(eb)) throw new RangeError("exponents must be integers");
  const ea_ = BigInt(ea);
  const eb_ = BigInt(eb);
  let x = a;
  let y = b;
  if (ea_ > eb_) x = a * pow10(ea_ - eb_);
  else if (eb_ > ea_) y = b * pow10(eb_ - ea_);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `price <cmp> threshold` with exponent alignment. */
export function satisfiesComparator(
  price: bigint,
  priceExpo: number,
  threshold: bigint,
  thresholdExpo: number,
  comparator: ComparatorInput,
): boolean {
  const c = compareFixed(price, priceExpo, threshold, thresholdExpo);
  switch (normalizeComparator(comparator)) {
    case "GT":
      return c > 0;
    case "GTE":
      return c >= 0;
    case "LT":
      return c < 0;
    case "LTE":
      return c <= 0;
  }
}

/**
 * conf / price ≤ maxBps / 10_000, by integer cross-multiplication:
 *   conf × 10_000 ≤ price × maxBps
 * Requires price > 0 (caller checks separately; returns false otherwise).
 */
export function confidenceWithinBps(conf: bigint, price: bigint, maxConfidenceBps: number): boolean {
  if (!Number.isInteger(maxConfidenceBps) || maxConfidenceBps < 0) throw new RangeError("maxConfidenceBps must be a non-negative integer");
  if (price <= 0n || conf < 0n) return false;
  return conf * 10_000n <= price * BigInt(maxConfidenceBps);
}

export interface WindowBounds {
  /** targetTimestamp − preWindowSeconds (inclusive). */
  start: bigint;
  /** targetTimestamp + postWindowSeconds (inclusive). */
  end: bigint;
}

export function observationWindow(targetTimestamp: number | bigint, preWindowSeconds: number | bigint, postWindowSeconds: number | bigint): WindowBounds {
  const t = BigInt(targetTimestamp);
  const pre = BigInt(preWindowSeconds);
  const post = BigInt(postWindowSeconds);
  if (pre < 0n || post < 0n) throw new RangeError("window lengths must be >= 0");
  return { start: t - pre, end: t + post };
}

/** -1 before the window, 0 inside (inclusive bounds), 1 after. */
export function positionInWindow(publishTime: bigint, w: WindowBounds): -1 | 0 | 1 {
  if (publishTime < w.start) return -1;
  if (publishTime > w.end) return 1;
  return 0;
}

/** observedAt − publishTime ≤ maxStalenessSeconds (a publish time in the future is NOT stale; checked separately). */
export function withinStaleness(publishTime: bigint, observedAt: bigint, maxStalenessSeconds: number | bigint): boolean {
  return observedAt - publishTime <= BigInt(maxStalenessSeconds);
}

/** publishTime must not be later than the observation time plus an allowed clock skew. */
export function notInFuture(publishTime: bigint, observedAt: bigint, maxClockSkewSeconds: number | bigint): boolean {
  return publishTime <= observedAt + BigInt(maxClockSkewSeconds);
}

/** Exact 32-byte feed id equality on normalized lowercase hex (no 0x). */
export function feedIdEquals(actualHex: string, expectedHex: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/^0x/, "");
  const a = norm(actualHex);
  const e = norm(expectedHex);
  return /^[0-9a-f]{64}$/.test(a) && /^[0-9a-f]{64}$/.test(e) && a === e;
}
