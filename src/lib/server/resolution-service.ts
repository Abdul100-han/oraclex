/**
 * Server glue for resolution APIs: registry lookup → capture → engine → persistence → settlement.
 * The winning side is never read from the request.
 */
import "server-only";

import { FEEDS, type FeedConfig } from "@/config/feeds";
import { getAuthorityKeypair } from "@/config/security";
import { evaluateEvidence, type LifecycleStage } from "@/lib/oracle/engine";
import { captureSnapshot, decodePriceUpdateV2, type OracleSnapshot, serializeUpdate } from "@/lib/oracle/pyth";
import { createDevnetContext } from "@/lib/predict/client";
import { engineRulesFrom, findRegistryEntry, loadRegistry, type RegistryEntry } from "@/lib/predict/markets";
import { getResolution, recordEvidence, settleMarket } from "@/lib/predict/settlement";

let ctx: ReturnType<typeof createDevnetContext> | null = null;
const getCtx = () => (ctx ??= createDevnetContext());

export function findMarket(id: string): RegistryEntry | null {
  return findRegistryEntry(loadRegistry(), id) ?? null;
}

/** Current lifecycle view; derives pending/elapsed when no record exists yet. */
export function resolutionView(entry: RegistryEntry, now = Math.floor(Date.now() / 1000)) {
  const record = getResolution(entry.id);
  const rules = engineRulesFrom(entry.rules);
  let stage: LifecycleStage;
  let note: string;
  if (record) {
    stage = record.stage;
    note = record.history.at(-1)?.note ?? "";
  } else {
    const r = evaluateEvidence({ rules, snapshot: null, evaluatedAt: now });
    stage = r.status === "evidence_rejected" ? "evidence_rejected" : "pending_evidence";
    note = `${r.rejectionReason} (no evidence recorded)`;
  }
  const windowStart = rules.targetTimestamp - rules.preWindowSeconds;
  const windowEnd = rules.targetTimestamp + rules.postWindowSeconds;
  return {
    marketId: entry.id,
    marketPda: entry.marketPda,
    rules: { ...entry.rules, rulesHash: entry.rulesHash },
    observationWindow: { start: windowStart, end: windowEnd, state: now < windowStart ? "not_open" : now <= windowEnd ? "open" : "closed" },
    stage,
    note,
    evidence: record?.evidence ?? null,
    lastAttempt: record?.lastAttempt ?? null,
    attempts: record?.attempts ?? 0,
    settlement: record?.settlement ?? null,
    settlementSignature: record?.settlement?.signature ?? null,
    history: record?.history ?? [],
  };
}

export async function verifyMarket(entry: RegistryEntry) {
  const snapshot = await captureSnapshot(getCtx().connection, FEEDS[entry.rules.asset]);
  return recordEvidence(entry, snapshot, Math.floor(Date.now() / 1000));
}

export async function settle(entry: RegistryEntry) {
  return settleMarket(entry, getAuthorityKeypair(), getCtx());
}

/** Live telemetry + preview (integrity, freshness, confidence) — NOT a market decision. */
export async function oracleTelemetry(feed: FeedConfig, maxConfidenceBps = 100) {
  const snapshot: OracleSnapshot = await captureSnapshot(getCtx().connection, feed);
  let decoded = null;
  try {
    decoded = serializeUpdate(decodePriceUpdateV2(Buffer.from(snapshot.dataBase64, "base64")));
  } catch {
    decoded = null;
  }
  const preview = evaluateEvidence({
    rules: {
      asset: feed.key,
      feedId: feed.feedId,
      priceAccount: feed.devnetPriceAccount,
      exponent: feed.exponent,
      targetTimestamp: snapshot.observedAt,
      preWindowSeconds: feed.maxStalenessSeconds,
      postWindowSeconds: 0,
      comparator: "gt",
      thresholdPriceScaled: "0",
      maxStalenessSeconds: feed.maxStalenessSeconds,
      maxConfidenceBps,
    },
    snapshot,
    evaluatedAt: snapshot.observedAt,
  });
  const ageSeconds = decoded ? snapshot.observedAt - Number(decoded.publishTime) : null;
  return {
    feed: { key: feed.key, label: feed.label, feedId: feed.feedId, account: feed.devnetPriceAccount, exponent: feed.exponent, maxStalenessSeconds: feed.maxStalenessSeconds },
    account: { owner: snapshot.owner, slot: snapshot.slot, observedAt: snapshot.observedAt, observedAtSource: snapshot.observedAtSource },
    price: decoded,
    ageSeconds,
    preview: {
      purpose: "integrity + freshness + confidence of the current account; window = [observedAt − maxStaleness, observedAt]. Not a market decision.",
      maxConfidenceBps,
      valid: preview.status === "oracle_evidence_verified",
      rejectionReason: preview.rejectionReason,
      checks: preview.checks.filter((c) => c.id !== "outcome"),
    },
  };
}
