/**
 * ORACLEX deterministic resolution engine.
 *
 *   evaluateEvidence({ rules, snapshot, evaluatedAt, priorStage }) → EvaluationResult
 *
 * Pure: no I/O, no clock reads — `evaluatedAt` and the snapshot's `observedAt`
 * are inputs. The snapshot's RAW bytes are decoded here, so a stored evidence
 * record can be re-evaluated later and must reproduce the same outcome.
 *
 * All decisions use BigInt (see validator.ts). The engine never invents a price:
 * if any check fails, or no evidence exists, the result is `pending_evidence`
 * or `evidence_rejected` with an explicit `rejectionReason` and itemized checks,
 * and `outcome` is null.
 */
import { FEEDS, type FeedKey, PYTH_RECEIVER_PROGRAM_ID } from "@/config/feeds";

import { decodePriceUpdateV2, type OracleSnapshot, type PriceUpdateV2, serializeUpdate } from "./pyth";
import {
  type ComparatorInput,
  type ComparatorUpper,
  confidenceWithinBps,
  feedIdEquals,
  normalizeComparator,
  notInFuture,
  observationWindow,
  positionInWindow,
  satisfiesComparator,
  withinStaleness,
} from "./validator";

/** Max seconds a publishTime may lead the observation clock (validator / RPC clock skew). */
export const MAX_CLOCK_SKEW_SECONDS = 15;

export const LIFECYCLE_STAGES = [
  "pending_evidence",
  "evidence_rejected",
  "oracle_evidence_verified",
  "settlement_submitted",
  "settlement_confirmed",
  "market_claimable",
] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

/** Stages at/after which new evidence must never be recorded. */
export const EVIDENCE_LOCKED_STAGES: ReadonlySet<LifecycleStage> = new Set([
  "oracle_evidence_verified",
  "settlement_submitted",
  "settlement_confirmed",
  "market_claimable",
]);

export type RejectionReason =
  | "duplicate_evidence"
  | "missing_evidence"
  | "window_elapsed_without_evidence"
  | "wrong_feed"
  | "wrong_account"
  | "wrong_owner"
  | "undecodable_account"
  | "unverified_update"
  | "wrong_feed_id"
  | "exponent_mismatch"
  | "invalid_price"
  | "future_timestamp"
  | "before_window"
  | "after_window"
  | "stale_price"
  | "confidence_too_wide";

export interface EngineRules {
  asset: FeedKey;
  feedId: string;
  priceAccount: string;
  exponent: number;
  targetTimestamp: number;
  preWindowSeconds: number;
  postWindowSeconds: number;
  comparator: ComparatorInput;
  thresholdPriceScaled: string | bigint;
  maxStalenessSeconds: number;
  maxConfidenceBps: number;
}

export interface Check {
  id: string;
  result: "pass" | "fail" | "skip";
  detail: string;
}

export interface EvaluationResult {
  status: "oracle_evidence_verified" | "pending_evidence" | "evidence_rejected";
  outcome: "yes" | "no" | null;
  rejectionReason: RejectionReason | null;
  checks: Check[];
  window: { start: string; end: string };
  observation: ReturnType<typeof serializeUpdate> | null;
  comparison: null | { comparator: ComparatorUpper; price: string; priceExponent: number; threshold: string; thresholdExponent: number; holds: boolean };
  evaluatedAt: number;
}

export interface EvaluateInput {
  rules: EngineRules;
  snapshot: OracleSnapshot | null;
  /** Unix seconds — when this evaluation is made (used only for pending vs. elapsed). */
  evaluatedAt: number;
  /** Current persisted lifecycle stage of the market, if any. */
  priorStage?: LifecycleStage | null;
}

// Priority order = order of checks below.
const REASON_BY_CHECK: Record<string, RejectionReason> = {
  not_duplicate: "duplicate_evidence",
  evidence_present: "missing_evidence",
  feed_matches_rules: "wrong_feed",
  account_matches_rules: "wrong_account",
  owner_is_pyth_receiver: "wrong_owner",
  decodable_price_update_v2: "undecodable_account",
  verification_level_full: "unverified_update",
  feed_id_exact: "wrong_feed_id",
  exponent_matches: "exponent_mismatch",
  price_positive: "invalid_price",
  publish_time_not_future: "future_timestamp",
  within_observation_window: "before_window", // refined to after_window below
  within_staleness: "stale_price",
  confidence_within_bps: "confidence_too_wide",
};

export function evaluateEvidence(input: EvaluateInput): EvaluationResult {
  const { rules, snapshot, evaluatedAt, priorStage } = input;
  const comparator = normalizeComparator(rules.comparator);
  const threshold = BigInt(rules.thresholdPriceScaled);
  const w = observationWindow(rules.targetTimestamp, rules.preWindowSeconds, rules.postWindowSeconds);
  const checks: Check[] = [];
  const add = (id: string, ok: boolean | null, detail: string) => checks.push({ id, result: ok === null ? "skip" : ok ? "pass" : "fail", detail });
  const base = { window: { start: w.start.toString(), end: w.end.toString() }, evaluatedAt };
  const feed = FEEDS[rules.asset];

  // 1. duplicate guard — short-circuits: nothing is evaluated or recorded.
  if (priorStage && EVIDENCE_LOCKED_STAGES.has(priorStage)) {
    add("not_duplicate", false, `market already at stage "${priorStage}"; evidence is immutable`);
    return { ...base, status: "evidence_rejected", outcome: null, rejectionReason: "duplicate_evidence", checks, observation: null, comparison: null };
  }
  add("not_duplicate", true, priorStage ? `prior stage "${priorStage}" accepts new evidence` : "no prior evidence");

  // 2. presence
  if (!snapshot) {
    add("evidence_present", false, "no observation supplied");
    const elapsed = BigInt(evaluatedAt) > w.end;
    return {
      ...base,
      status: elapsed ? "evidence_rejected" : "pending_evidence",
      outcome: null,
      rejectionReason: elapsed ? "window_elapsed_without_evidence" : "missing_evidence",
      checks,
      observation: null,
      comparison: null,
    };
  }
  add("evidence_present", true, `snapshot of ${snapshot.account} at slot ${snapshot.slot}`);

  // 3–5. identity of the account
  add("feed_matches_rules", snapshot.feedKey === rules.asset, `snapshot feed ${snapshot.feedKey}, rules asset ${rules.asset}`);
  add(
    "account_matches_rules",
    snapshot.account === rules.priceAccount && rules.priceAccount === feed.devnetPriceAccount,
    `snapshot ${snapshot.account}, rules ${rules.priceAccount}, verified ${feed.devnetPriceAccount}`,
  );
  add("owner_is_pyth_receiver", snapshot.owner === PYTH_RECEIVER_PROGRAM_ID, `owner ${snapshot.owner}`);

  // 6. decode
  let u: PriceUpdateV2 | null = null;
  try {
    u = decodePriceUpdateV2(Buffer.from(snapshot.dataBase64, "base64"));
    add("decodable_price_update_v2", true, "PriceUpdateV2 decoded");
  } catch (e) {
    add("decodable_price_update_v2", false, e instanceof Error ? e.message : String(e));
  }

  const observedAt = BigInt(snapshot.observedAt);
  if (u) {
    add("verification_level_full", u.verificationLevel.kind === "Full", `verificationLevel ${JSON.stringify(u.verificationLevel)}`);
    add("feed_id_exact", feedIdEquals(u.feedId, rules.feedId) && feedIdEquals(rules.feedId, feed.feedId), `account feedId ${u.feedId}`);
    add("exponent_matches", u.exponent === feed.exponent, `exponent ${u.exponent}, expected ${feed.exponent}`);
    add("price_positive", u.price > 0n, `price ${u.price}`);
    add("publish_time_not_future", notInFuture(u.publishTime, observedAt, MAX_CLOCK_SKEW_SECONDS), `publishTime ${u.publishTime}, observedAt ${observedAt} (+${MAX_CLOCK_SKEW_SECONDS}s skew)`);
    const pos = positionInWindow(u.publishTime, w);
    add("within_observation_window", pos === 0, `publishTime ${u.publishTime} ${pos < 0 ? "<" : pos > 0 ? ">" : "∈"} [${w.start}, ${w.end}]`);
    add(
      "within_staleness",
      withinStaleness(u.publishTime, observedAt, rules.maxStalenessSeconds),
      `observedAt − publishTime = ${observedAt - u.publishTime}s, max ${rules.maxStalenessSeconds}s`,
    );
    add(
      "confidence_within_bps",
      u.price > 0n ? confidenceWithinBps(u.conf, u.price, rules.maxConfidenceBps) : false,
      `conf×10000 = ${u.conf * 10_000n} vs price×maxBps = ${u.price > 0n ? u.price * BigInt(rules.maxConfidenceBps) : "n/a (price ≤ 0)"}`,
    );
  } else {
    for (const id of ["verification_level_full", "feed_id_exact", "exponent_matches", "price_positive", "publish_time_not_future", "within_observation_window", "within_staleness", "confidence_within_bps"]) {
      add(id, null, "skipped: account not decodable");
    }
  }

  const observation = u ? serializeUpdate(u) : null;
  const firstFail = checks.find((c) => c.result === "fail");
  if (firstFail) {
    let reason = REASON_BY_CHECK[firstFail.id];
    let status: EvaluationResult["status"] = "evidence_rejected";
    if (firstFail.id === "within_observation_window" && u) {
      if (u.publishTime > w.end) reason = "after_window";
      // Feed hasn't published inside the window yet, and the window is still open → wait.
      else if (observedAt <= w.end) status = "pending_evidence";
    }
    return { ...base, status, outcome: null, rejectionReason: reason, checks, observation, comparison: null };
  }

  // All checks passed → deterministic outcome.
  const holds = satisfiesComparator(u!.price, u!.exponent, threshold, rules.exponent, comparator);
  add("outcome", true, `price ${u!.price}e${u!.exponent} ${comparator} ${threshold}e${rules.exponent} → ${holds ? "YES" : "NO"}`);
  return {
    ...base,
    status: "oracle_evidence_verified",
    outcome: holds ? "yes" : "no",
    rejectionReason: null,
    checks,
    observation,
    comparison: { comparator, price: u!.price.toString(), priceExponent: u!.exponent, threshold: threshold.toString(), thresholdExponent: rules.exponent, holds },
  };
}

/**
 * Deterministic choice among several captured snapshots (e.g. a capture log):
 * the VERIFIED evaluation with the earliest publishTime (ties → lowest slot).
 * Mirrors the live policy "first valid in-window observation wins".
 */
export function selectEvidence(rules: EngineRules, snapshots: readonly OracleSnapshot[], evaluatedAt: number) {
  const evaluations = snapshots.map((snapshot) => ({ snapshot, result: evaluateEvidence({ rules, snapshot, evaluatedAt }) }));
  const verified = evaluations
    .filter((e) => e.result.status === "oracle_evidence_verified")
    .sort((a, b) => {
      const pa = BigInt(a.result.observation!.publishTime);
      const pb = BigInt(b.result.observation!.publishTime);
      return pa < pb ? -1 : pa > pb ? 1 : a.snapshot.slot - b.snapshot.slot;
    });
  return { chosen: verified[0] ?? null, evaluations };
}
