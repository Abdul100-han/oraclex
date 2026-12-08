/**
 * Deterministic unit tests for the ORACLEX oracle engine (no network, no clock).
 *
 *   pnpm test:oracle
 *
 * Fixtures are real PriceUpdateV2 byte layouts (encoded below), fed through the
 * same decoder the live path uses.
 */
import assert from "node:assert/strict";

import { FEEDS, PYTH_RECEIVER_PROGRAM_ID } from "../src/config/feeds";
import { type EngineRules, evaluateEvidence, type EvaluationResult, selectEvidence } from "../src/lib/oracle/engine";
import { decodePriceUpdateV2, type OracleSnapshot, PRICE_UPDATE_V2_DISCRIMINATOR } from "../src/lib/oracle/pyth";
import { compareFixed, confidenceWithinBps } from "../src/lib/oracle/validator";

// ───────────────────────────── fixtures ─────────────────────────────
const T = 1_800_000_000; // target timestamp
const SOL = FEEDS.SOL_USD;
const BTC = FEEDS.BTC_USD;
const WRITE_AUTH = Buffer.alloc(32, 7);

interface Fx {
  feedIdHex?: string;
  price?: bigint;
  conf?: bigint;
  exponent?: number;
  publishTime?: bigint;
  verification?: "Full" | { partial: number };
  discriminator?: Uint8Array;
}

function encodePriceUpdateV2(f: Fx = {}): Buffer {
  const parts: Buffer[] = [Buffer.from(f.discriminator ?? PRICE_UPDATE_V2_DISCRIMINATOR), WRITE_AUTH];
  const v = f.verification ?? "Full";
  parts.push(v === "Full" ? Buffer.from([1]) : Buffer.from([0, v.partial]));
  parts.push(Buffer.from(f.feedIdHex ?? SOL.feedId, "hex"));
  const nums = Buffer.alloc(8 + 8 + 4 + 8 + 8 + 8 + 8 + 8);
  let o = 0;
  nums.writeBigInt64LE(f.price ?? 5_843_000_000n, o); o += 8;
  nums.writeBigUInt64LE(f.conf ?? 2_000_000n, o); o += 8;
  nums.writeInt32LE(f.exponent ?? -8, o); o += 4;
  nums.writeBigInt64LE(f.publishTime ?? BigInt(T + 5), o); o += 8;
  nums.writeBigInt64LE((f.publishTime ?? BigInt(T + 5)) - 1n, o); o += 8;
  nums.writeBigInt64LE(f.price ?? 5_843_000_000n, o); o += 8;
  nums.writeBigUInt64LE(f.conf ?? 2_000_000n, o); o += 8;
  nums.writeBigUInt64LE(123_456n, o);
  parts.push(nums);
  return Buffer.concat(parts);
}

function snap(f: Fx = {}, over: Partial<OracleSnapshot> = {}): OracleSnapshot {
  return {
    source: "pyth_receiver_onchain",
    feedKey: "SOL_USD",
    account: SOL.devnetPriceAccount,
    owner: PYTH_RECEIVER_PROGRAM_ID,
    dataBase64: encodePriceUpdateV2(f).toString("base64"),
    slot: 1000,
    observedAt: T + 10,
    observedAtSource: "block_time",
    serverClock: T + 10,
    ...over,
  };
}

const rules = (over: Partial<EngineRules> = {}): EngineRules => ({
  asset: "SOL_USD",
  feedId: SOL.feedId,
  priceAccount: SOL.devnetPriceAccount,
  exponent: -8,
  targetTimestamp: T,
  preWindowSeconds: 0,
  postWindowSeconds: 120,
  comparator: "gt",
  thresholdPriceScaled: "5843000000", // $58.43
  maxStalenessSeconds: 120,
  maxConfidenceBps: 100,
  ...over,
});

const ev = (s: OracleSnapshot | null, r: EngineRules = rules(), evaluatedAt = T + 30, priorStage: Parameters<typeof evaluateEvidence>[0]["priorStage"] = null) =>
  evaluateEvidence({ rules: r, snapshot: s, evaluatedAt, priorStage });

// ───────────────────────────── tiny runner ─────────────────────────────
let passed = 0;
let failed = 0;
let assertions = 0;
const results: string[] = [];
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    results.push(`PASS  ${name}`);
  } catch (e) {
    failed++;
    results.push(`FAIL  ${name}\n      ${(e as Error).message.split("\n").join("\n      ")}`);
  }
}
function expectStatus(r: EvaluationResult, status: EvaluationResult["status"], reason: EvaluationResult["rejectionReason"], outcome: EvaluationResult["outcome"] = null) {
  assertions += 3;
  assert.equal(r.status, status, `status: ${JSON.stringify(r.checks.filter((c) => c.result === "fail"))}`);
  assert.equal(r.rejectionReason, reason);
  assert.equal(r.outcome, outcome);
  if (status !== "oracle_evidence_verified") {
    assertions++;
    assert.equal(r.comparison, null, "rejected evaluations must not carry a comparison/price decision");
  }
}
const failedCheck = (r: EvaluationResult, id: string) => {
  assertions++;
  assert.equal(r.checks.find((c) => c.id === id)?.result, "fail", `check ${id} should fail`);
};

// ───────────────────────────── 1. valid ─────────────────────────────
test("1. correct feed & valid observation → oracle_evidence_verified with all checks passing", () => {
  const r = ev(snap({ price: 5_900_000_000n }));
  expectStatus(r, "oracle_evidence_verified", null, "yes");
  assertions += 3;
  assert.ok(r.checks.every((c) => c.result === "pass"), "all checks pass");
  assert.equal(r.observation?.price, "5900000000");
  assert.equal(r.comparison?.holds, true);
});
test("1b. pre-window: publishTime 10s before target accepted when preWindowSeconds=30", () => {
  const r = ev(snap({ publishTime: BigInt(T - 10) }, { observedAt: T - 5 }), rules({ preWindowSeconds: 30 }));
  expectStatus(r, "oracle_evidence_verified", null, "no");
});
test("1c. determinism: identical input → deep-equal output", () => {
  assertions++;
  assert.deepEqual(ev(snap()), ev(snap()));
});

// ───────────────────────────── 2. wrong feed ─────────────────────────────
test("2. wrong feed ID in account bytes (BTC id in SOL account) → evidence_rejected/wrong_feed_id", () => {
  const r = ev(snap({ feedIdHex: BTC.feedId }));
  expectStatus(r, "evidence_rejected", "wrong_feed_id");
  failedCheck(r, "feed_id_exact");
});
test("2b. one flipped byte of feed ID → wrong_feed_id", () => {
  const bad = SOL.feedId.slice(0, 62) + (SOL.feedId.endsWith("6d") ? "6e" : "6d");
  expectStatus(ev(snap({ feedIdHex: bad })), "evidence_rejected", "wrong_feed_id");
});
test("2c. snapshot of BTC account against SOL rules → wrong_feed", () => {
  expectStatus(ev(snap({ feedIdHex: BTC.feedId }, { feedKey: "BTC_USD", account: BTC.devnetPriceAccount })), "evidence_rejected", "wrong_feed");
});
test("2d. right feed key but foreign account address → wrong_account", () => {
  expectStatus(ev(snap({}, { account: "11111111111111111111111111111111" })), "evidence_rejected", "wrong_account");
});
test("2e. account not owned by Pyth Receiver → wrong_owner", () => {
  expectStatus(ev(snap({}, { owner: "11111111111111111111111111111111" })), "evidence_rejected", "wrong_owner");
});
test("2f. bad discriminator → undecodable_account; downstream checks skipped", () => {
  const r = ev(snap({ discriminator: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]) }));
  expectStatus(r, "evidence_rejected", "undecodable_account");
  assertions++;
  assert.equal(r.checks.find((c) => c.id === "within_observation_window")?.result, "skip");
});

// ───────────────────────────── 3. stale ─────────────────────────────
test("3. stale: observedAt − publishTime = 121s > maxStaleness 120 → stale_price", () => {
  const r = ev(snap({ publishTime: BigInt(T + 5) }, { observedAt: T + 126 }), rules({ postWindowSeconds: 300 }));
  expectStatus(r, "evidence_rejected", "stale_price");
  failedCheck(r, "within_staleness");
});
test("3b. staleness boundary: exactly 120s old → accepted", () => {
  expectStatus(ev(snap({ publishTime: BigInt(T + 5) }, { observedAt: T + 125 }), rules({ postWindowSeconds: 300 })), "oracle_evidence_verified", null, "no");
});

// ───────────────────────────── 4. timestamp ─────────────────────────────
test("4. publishTime after window end (T+121, window [T, T+120]) → after_window", () => {
  const r = ev(snap({ publishTime: BigInt(T + 121) }, { observedAt: T + 125 }));
  expectStatus(r, "evidence_rejected", "after_window");
  failedCheck(r, "within_observation_window");
});
test("4b. publishTime before window while window still open → pending_evidence/before_window", () => {
  expectStatus(ev(snap({ publishTime: BigInt(T - 1) }, { observedAt: T + 3 })), "pending_evidence", "before_window");
});
test("4c. publishTime before window, observed after window closed → evidence_rejected/before_window", () => {
  expectStatus(ev(snap({ publishTime: BigInt(T - 1) }, { observedAt: T + 121 }), rules({ maxStalenessSeconds: 7200 })), "evidence_rejected", "before_window");
});
test("4d. window bounds inclusive: publishTime == start and == end accepted", () => {
  expectStatus(ev(snap({ publishTime: BigInt(T) })), "oracle_evidence_verified", null, "no");
  expectStatus(ev(snap({ publishTime: BigInt(T + 120) }, { observedAt: T + 121 })), "oracle_evidence_verified", null, "no");
});
test("4e. publishTime 16s in the future of observedAt (skew 15) → future_timestamp", () => {
  expectStatus(ev(snap({ publishTime: BigInt(T + 26) }, { observedAt: T + 10 })), "evidence_rejected", "future_timestamp");
});

// ───────────────────────────── 5. confidence ─────────────────────────────
test("5. conf/price above maxConfidenceBps → confidence_too_wide", () => {
  // price 5_843_000_000, 100 bps → max conf 58_430_000; use 58_430_001
  const r = ev(snap({ conf: 58_430_001n }));
  expectStatus(r, "evidence_rejected", "confidence_too_wide");
  failedCheck(r, "confidence_within_bps");
});
test("5b. conf exactly at the bps limit → accepted (≤)", () => {
  expectStatus(ev(snap({ conf: 58_430_000n })), "oracle_evidence_verified", null, "no");
});

// ───────────────────────────── 6. invalid price / unverified ─────────────────────────────
test("6. price = 0 → invalid_price", () => {
  expectStatus(ev(snap({ price: 0n })), "evidence_rejected", "invalid_price");
});
test("6b. price < 0 → invalid_price", () => {
  expectStatus(ev(snap({ price: -1n })), "evidence_rejected", "invalid_price");
});
test("6c. Partial verification level → unverified_update", () => {
  expectStatus(ev(snap({ verification: { partial: 3 } })), "evidence_rejected", "unverified_update");
});
test("6d. exponent −6 in account (feed is −8) → exponent_mismatch", () => {
  expectStatus(ev(snap({ exponent: -6 })), "evidence_rejected", "exponent_mismatch");
});

// ───────────────────────────── 7–9. comparator matrix ─────────────────────────────
const TH = 5_843_000_000n;
const matrix: [string, bigint, Record<"gt" | "gte" | "lt" | "lte", "yes" | "no">][] = [
  ["7. price strictly ABOVE threshold", TH + 1n, { gt: "yes", gte: "yes", lt: "no", lte: "no" }],
  ["8. price strictly BELOW threshold", TH - 1n, { gt: "no", gte: "no", lt: "yes", lte: "yes" }],
  ["9. price EXACTLY at threshold", TH, { gt: "no", gte: "yes", lt: "no", lte: "yes" }],
];
for (const [name, price, expected] of matrix) {
  for (const cmp of ["gt", "gte", "lt", "lte"] as const) {
    test(`${name}: ${cmp.toUpperCase()} → ${expected[cmp].toUpperCase()}`, () => {
      expectStatus(ev(snap({ price }), rules({ comparator: cmp })), "oracle_evidence_verified", null, expected[cmp]);
    });
  }
}
test("9b. exponent alignment: threshold 5843 @ e-2 == price 5843000000 @ e-8 (GTE→YES, GT→NO)", () => {
  assertions += 3;
  assert.equal(compareFixed(5_843_000_000n, -8, 5_843n, -2), 0);
  expectStatus(ev(snap(), rules({ comparator: "gte", thresholdPriceScaled: "5843", exponent: -2 })), "oracle_evidence_verified", null, "yes");
  expectStatus(ev(snap(), rules({ comparator: "gt", thresholdPriceScaled: "5843", exponent: -2 })), "oracle_evidence_verified", null, "no");
});
test("9c. exact BigInt beyond 2^53: (2^62) vs (2^62 − 1) never collapses like floats", () => {
  const big = 2n ** 62n;
  assertions += 3;
  assert.equal(Number(big) === Number(big - 1n), true, "sanity: floats cannot distinguish these");
  assert.equal(compareFixed(big, -8, big - 1n, -8), 1);
  assert.equal(confidenceWithinBps(big / 10_000n, big, 1), true);
  expectStatus(ev(snap({ price: big, conf: 1n }), rules({ comparator: "gt", thresholdPriceScaled: (big - 1n).toString() })), "oracle_evidence_verified", null, "yes");
});

// ───────────────────────────── 10. missing / duplicate ─────────────────────────────
test("10. missing evidence while window open → pending_evidence/missing_evidence", () => {
  expectStatus(ev(null, rules(), T + 60), "pending_evidence", "missing_evidence");
});
test("10b. missing evidence after window closed → evidence_rejected/window_elapsed_without_evidence", () => {
  expectStatus(ev(null, rules(), T + 121), "evidence_rejected", "window_elapsed_without_evidence");
});
for (const stage of ["oracle_evidence_verified", "settlement_submitted", "settlement_confirmed", "market_claimable"] as const) {
  test(`10c. duplicate evidence at stage ${stage} → evidence_rejected/duplicate_evidence (nothing evaluated)`, () => {
    const r = ev(snap({ price: TH + 1n }), rules(), T + 30, stage);
    expectStatus(r, "evidence_rejected", "duplicate_evidence");
    assertions += 2;
    assert.equal(r.observation, null);
    assert.equal(r.checks.length, 1);
  });
}
test("10d. prior stage evidence_rejected / pending_evidence still accepts new evidence", () => {
  expectStatus(ev(snap(), rules(), T + 30, "evidence_rejected"), "oracle_evidence_verified", null, "no");
  expectStatus(ev(snap(), rules(), T + 30, "pending_evidence"), "oracle_evidence_verified", null, "no");
});
test("10e. selectEvidence picks the earliest valid in-window publishTime, ignores invalid ones", () => {
  const s1 = snap({ publishTime: BigInt(T - 3), price: TH + 9n }, { observedAt: T, slot: 1 }); // before window
  const s2 = snap({ publishTime: BigInt(T + 20), price: TH - 5n }, { observedAt: T + 22, slot: 3 }); // valid, later
  const s3 = snap({ publishTime: BigInt(T + 8), price: TH + 5n }, { observedAt: T + 9, slot: 2 }); // valid, earliest
  const s4 = snap({ publishTime: BigInt(T + 9), price: TH + 5n, conf: 10n ** 12n }, { observedAt: T + 10, slot: 4 }); // wide conf
  const { chosen, evaluations } = selectEvidence(rules(), [s2, s4, s1, s3], T + 200);
  assertions += 3;
  assert.equal(chosen?.snapshot.slot, 2);
  assert.equal(chosen?.result.outcome, "yes");
  assert.equal(evaluations.filter((e) => e.result.status === "oracle_evidence_verified").length, 2);
});
test("decoder round-trip of fixture", () => {
  const u = decodePriceUpdateV2(encodePriceUpdateV2({ price: 123n, conf: 4n, publishTime: 99n }));
  assertions += 4;
  assert.equal(u.price, 123n);
  assert.equal(u.conf, 4n);
  assert.equal(u.publishTime, 99n);
  assert.equal(u.feedId, SOL.feedId);
});

console.log(results.join("\n"));
console.log(`\n${passed} passed, ${failed} failed, ${assertions} assertions`);
process.exitCode = failed ? 1 : 0;
