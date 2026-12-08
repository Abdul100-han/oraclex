/**
 * ORACLEX resolution lifecycle + on-chain settlement.
 *
 * Persistence: data/oraclex-resolutions.json (no secrets; evidence = raw Pyth
 * account bytes + decoded values + checks; settlement signatures).
 *
 * Lifecycle:
 *   pending_evidence ─┬─> evidence_rejected ─(new capture)─┐
 *                     └─> oracle_evidence_verified <───────┘
 *                            └─> settlement_submitted ─> settlement_confirmed ─> market_claimable
 *
 * Guarantees:
 *   - The winning side is NEVER an input: it is recomputed from the stored
 *     evidence by the deterministic engine immediately before settlement.
 *   - Evidence is immutable once verified (engine duplicate guard + persisted stage).
 *   - Duplicate settlement is prevented by an in-process per-market lock AND the
 *     persisted stage; an already-resolved on-chain market is reconciled, never re-sent.
 *   - The settlement signature is persisted BEFORE broadcasting, so a crash
 *     between send and confirm is recoverable (status lookup, no blind resend).
 *
 * Server/script only (node:fs). The Builder Authority keypair is passed in by the
 * caller (API route: server-only `getAuthorityKeypair()`; scripts: .env.local).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { CU, mapAnchorError } from "@pm-amm/sdk";
import { ComputeBudgetProgram, type Keypair, PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { z } from "zod";

import { CLUSTER } from "@/config/network";
import { EVIDENCE_LOCKED_STAGES, type EvaluationResult, evaluateEvidence, LIFECYCLE_STAGES, type LifecycleStage } from "@/lib/oracle/engine";
import type { OracleSnapshot } from "@/lib/oracle/pyth";
import { type DevnetContext, createSigningPredictClient } from "@/lib/predict/client";
import { engineRulesFrom, hashRules, type RegistryEntry } from "@/lib/predict/markets";

// ───────────────────────────── schema ─────────────────────────────

const SnapshotSchema = z
  .object({
    source: z.literal("pyth_receiver_onchain"),
    feedKey: z.enum(["SOL_USD", "BTC_USD", "ETH_USD"]),
    account: z.string(),
    owner: z.string(),
    dataBase64: z.string(),
    slot: z.number().int(),
    observedAt: z.number().int(),
    observedAtSource: z.enum(["block_time", "server_clock"]),
    serverClock: z.number().int(),
  })
  .strict();

/** EvaluationResult is engine output; stored as-is (validated loosely, re-derived before use). */
const EvaluationShape = z
  .object({ status: z.string(), outcome: z.enum(["yes", "no"]).nullable(), rejectionReason: z.string().nullable(), checks: z.array(z.unknown()), evaluatedAt: z.number().int() })
  .passthrough();
const EvaluationSchema = z.custom<EvaluationResult>((v) => EvaluationShape.safeParse(v).success, "invalid stored evaluation");

const ResolutionRecordSchema = z
  .object({
    marketId: z.string(),
    marketPda: z.string(),
    rulesHash: z.string(),
    stage: z.enum(LIFECYCLE_STAGES),
    updatedAt: z.string(),
    history: z.array(z.object({ stage: z.enum(LIFECYCLE_STAGES), at: z.string(), note: z.string() }).strict()),
    attempts: z.number().int().min(0),
    lastAttempt: z.object({ at: z.string(), snapshot: SnapshotSchema.nullable(), result: EvaluationSchema }).strict().nullable(),
    evidence: z
      .object({
        recordedAt: z.string(),
        evidenceHash: z.string().regex(/^[0-9a-f]{64}$/),
        outcome: z.enum(["yes", "no"]),
        snapshot: SnapshotSchema,
        result: EvaluationSchema,
      })
      .strict()
      .nullable(),
    settlement: z
      .object({
        side: z.enum(["yes", "no"]),
        signature: z.string(),
        submittedAt: z.string(),
        lastValidBlockHeight: z.number().int(),
        confirmedAt: z.string().nullable(),
        confirmedSlot: z.number().int().nullable(),
        onChain: z.object({ resolved: z.boolean(), winningSide: z.number().int(), verifiedAt: z.string() }).strict().nullable(),
        error: z.string().nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ResolutionRecord = z.infer<typeof ResolutionRecordSchema>;

const StoreSchema = z
  .object({ version: z.literal(1), network: z.literal(CLUSTER), resolutions: z.record(z.string(), ResolutionRecordSchema) })
  .strict();
type Store = z.infer<typeof StoreSchema>;

// ───────────────────────────── persistence ─────────────────────────────

const storeFile = () => path.join(process.cwd(), "data", "oraclex-resolutions.json");

export function loadResolutionStore(): Store {
  if (!existsSync(path.join(process.cwd(), "data", "oraclex-resolutions.json"))) return { version: 1, network: CLUSTER, resolutions: {} };
  return StoreSchema.parse(JSON.parse(readFileSync(path.join(process.cwd(), "data", "oraclex-resolutions.json"), "utf8")));
}

function saveRecord(rec: ResolutionRecord): ResolutionRecord {
  const store = loadResolutionStore();
  const parsed = ResolutionRecordSchema.parse(rec);
  store.resolutions[rec.marketId] = parsed;
  const file = storeFile();
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(StoreSchema.parse(store), null, 2)}\n`, "utf8");
  renameSync(tmp, file);
  return parsed;
}

export function getResolution(marketId: string): ResolutionRecord | null {
  return loadResolutionStore().resolutions[marketId] ?? null;
}

function newRecord(entry: RegistryEntry): ResolutionRecord {
  const at = new Date().toISOString();
  return {
    marketId: entry.id,
    marketPda: entry.marketPda,
    rulesHash: entry.rulesHash,
    stage: "pending_evidence",
    updatedAt: at,
    history: [{ stage: "pending_evidence", at, note: "record created" }],
    attempts: 0,
    lastAttempt: null,
    evidence: null,
    settlement: null,
  };
}

function transition(rec: ResolutionRecord, stage: LifecycleStage, note: string): ResolutionRecord {
  const at = new Date().toISOString();
  return { ...rec, stage, updatedAt: at, history: [...rec.history, { stage, at, note }] };
}

export function evidenceHash(snapshot: OracleSnapshot): string {
  const canonical = JSON.stringify([snapshot.source, snapshot.feedKey, snapshot.account, snapshot.owner, snapshot.dataBase64, snapshot.slot, snapshot.observedAt, snapshot.observedAtSource]);
  return createHash("sha256").update(canonical).digest("hex");
}

// ───────────────────────────── locks ─────────────────────────────

export class ResolutionLockedError extends Error {
  constructor(marketId: string) {
    super(`resolution for market ${marketId} is already in progress`);
    this.name = "ResolutionLockedError";
  }
}

const locks = new Map<string, Promise<unknown>>();
async function withMarketLock<T>(marketId: string, fn: () => Promise<T>): Promise<T> {
  if (locks.has(marketId)) throw new ResolutionLockedError(marketId);
  const p = fn();
  locks.set(marketId, p);
  try {
    return await p;
  } finally {
    locks.delete(marketId);
  }
}

function assertRegistryIntegrity(entry: RegistryEntry, rec: ResolutionRecord | null) {
  if (hashRules(entry.rules) !== entry.rulesHash) throw new Error("registry rules were modified (rulesHash mismatch)");
  if (rec && rec.rulesHash !== entry.rulesHash) throw new Error("resolution record was created for different rules");
}

// ───────────────────────────── evidence ─────────────────────────────

export interface RecordEvidenceResult {
  recorded: boolean;
  stage: LifecycleStage;
  evaluation: EvaluationResult;
  record: ResolutionRecord;
}

/**
 * Evaluate a snapshot against the market's immutable rules and persist the result.
 * Duplicate evidence (market already verified/settled) is rejected WITHOUT writing.
 */
export function recordEvidence(entry: RegistryEntry, snapshot: OracleSnapshot | null, evaluatedAt: number): Promise<RecordEvidenceResult> {
  return withMarketLock(entry.id, async () => {
    const existing = getResolution(entry.id);
    assertRegistryIntegrity(entry, existing);
    const rec = existing ?? newRecord(entry);
    const evaluation = evaluateEvidence({ rules: engineRulesFrom(entry.rules), snapshot, evaluatedAt, priorStage: existing?.stage ?? null });

    if (evaluation.rejectionReason === "duplicate_evidence") {
      return { recorded: false, stage: rec.stage, evaluation, record: rec };
    }
    const at = new Date().toISOString();
    let next: ResolutionRecord = { ...rec, attempts: rec.attempts + 1, lastAttempt: { at, snapshot, result: evaluation } };
    if (evaluation.status === "oracle_evidence_verified" && snapshot && evaluation.outcome) {
      next = transition(
        { ...next, evidence: { recordedAt: at, evidenceHash: evidenceHash(snapshot), outcome: evaluation.outcome, snapshot, result: evaluation } },
        "oracle_evidence_verified",
        `evidence verified: outcome ${evaluation.outcome.toUpperCase()} (publishTime ${evaluation.observation?.publishTime}, slot ${snapshot.slot})`,
      );
    } else if (next.stage !== evaluation.status) {
      next = transition(next, evaluation.status, `${evaluation.rejectionReason}`);
    } else {
      next = { ...next, updatedAt: at };
    }
    const saved = saveRecord(next);
    return { recorded: true, stage: saved.stage, evaluation, record: saved };
  });
}

// ───────────────────────────── settlement ─────────────────────────────

export class SettlementError extends Error {
  constructor(
    message: string,
    readonly code: "not_ready" | "already_settled" | "tamper" | "not_authority" | "market_not_expired" | "onchain_mismatch" | "tx_failed",
    readonly retryable = false,
  ) {
    super(message);
    this.name = "SettlementError";
  }
}

export interface SettleResult {
  stage: LifecycleStage;
  side: "yes" | "no";
  signature: string | null;
  reconciled: boolean;
  record: ResolutionRecord;
}

const SIDE_TO_WINNING: Record<"yes" | "no", number> = { yes: 1, no: 2 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Resolve the market on-chain from VERIFIED evidence. No side parameter by design.
 * Requires stage oracle_evidence_verified (or a recoverable settlement_* stage).
 */
export function settleMarket(entry: RegistryEntry, authority: Keypair, ctx?: DevnetContext): Promise<SettleResult> {
  return withMarketLock(entry.id, async () => {
    let rec = getResolution(entry.id);
    assertRegistryIntegrity(entry, rec);
    if (!rec || !rec.evidence) throw new SettlementError(`market ${entry.id} has no verified evidence (stage ${rec?.stage ?? "none"})`, "not_ready");
    if (rec.stage === "market_claimable") {
      return { stage: rec.stage, side: rec.evidence.outcome, signature: rec.settlement?.signature ?? null, reconciled: false, record: rec };
    }
    if (!EVIDENCE_LOCKED_STAGES.has(rec.stage)) throw new SettlementError(`stage ${rec.stage} is not settleable`, "not_ready");

    // Re-derive the outcome from the stored raw evidence. Never trust the stored outcome alone.
    const ev = rec.evidence;
    if (evidenceHash(ev.snapshot) !== ev.evidenceHash) throw new SettlementError("stored evidence hash mismatch", "tamper");
    const recheck = evaluateEvidence({ rules: engineRulesFrom(entry.rules), snapshot: ev.snapshot, evaluatedAt: ev.result.evaluatedAt, priorStage: null });
    if (recheck.status !== "oracle_evidence_verified" || recheck.outcome !== ev.outcome) {
      throw new SettlementError(`re-evaluation of stored evidence gave ${recheck.status}/${recheck.outcome}, stored ${ev.outcome}`, "tamper");
    }
    const side = recheck.outcome;
    const expectedWinning = SIDE_TO_WINNING[side];

    if (!authority.publicKey.equals(new PublicKey(entry.authority))) {
      throw new SettlementError(`signer ${authority.publicKey.toBase58()} is not the market authority ${entry.authority}`, "not_authority");
    }
    const client = await createSigningPredictClient(authority, ctx);
    const market = new PublicKey(entry.marketPda);

    const finalize = async (signature: string | null, note: string): Promise<SettleResult> => {
      let m = null;
      for (let i = 0; i < 5; i++) {
        m = await client.fetchMarket(market);
        if (m?.resolved) break;
        await sleep(1500);
      }
      if (!m || !m.resolved || m.winningSide !== expectedWinning) {
        const msg = `on-chain market state after settlement: resolved=${m?.resolved} winningSide=${m?.winningSide}, expected ${expectedWinning}`;
        rec = saveRecord({ ...rec!, settlement: rec!.settlement ? { ...rec!.settlement, error: msg } : null });
        throw new SettlementError(msg, "onchain_mismatch");
      }
      const onChain = { resolved: m.resolved, winningSide: m.winningSide, verifiedAt: new Date().toISOString() };
      rec = transition({ ...rec!, settlement: rec!.settlement ? { ...rec!.settlement, onChain, error: null } : null }, "market_claimable", note);
      rec = saveRecord(rec);
      return { stage: rec.stage, side, signature, reconciled: signature === null, record: rec };
    };

    // Already resolved on-chain? Reconcile instead of re-sending.
    const before = await client.fetchMarket(market);
    if (!before) throw new SettlementError(`market account ${entry.marketPda} not found`, "not_ready");
    if (before.resolved) {
      if (before.winningSide !== expectedWinning) {
        throw new SettlementError(`market already resolved on-chain with winningSide ${before.winningSide}, evidence says ${expectedWinning}`, "onchain_mismatch");
      }
      if (rec.stage !== "settlement_confirmed") rec = saveRecord(transition(rec, "settlement_confirmed", "already resolved on-chain (reconciled, no tx sent)"));
      return finalize(rec.settlement?.signature ?? null, "on-chain state verified (reconciled)");
    }

    // Recover a previously submitted tx before considering a resend.
    if (rec.settlement && (rec.stage === "settlement_submitted" || rec.stage === "settlement_confirmed")) {
      const st = await client.connection.getSignatureStatus(rec.settlement.signature, { searchTransactionHistory: true });
      if (st.value && !st.value.err && st.value.confirmationStatus !== "processed") {
        rec = saveRecord(
          transition({ ...rec, settlement: { ...rec.settlement, confirmedAt: new Date().toISOString(), confirmedSlot: st.value.slot, error: null } }, "settlement_confirmed", "recovered confirmed signature"),
        );
        return finalize(rec.settlement!.signature, "on-chain resolved state verified after recovery");
      }
      const height = await client.connection.getBlockHeight("confirmed");
      if (!st.value && height <= rec.settlement.lastValidBlockHeight) {
        throw new SettlementError(`settlement tx ${rec.settlement.signature} still pending; retry later`, "not_ready", true);
      }
      rec = saveRecord(transition(rec, "oracle_evidence_verified", `previous settlement tx ${rec.settlement.signature} did not land; resubmitting`));
    }

    // The program requires Clock ≥ endTs. Check chain time first (no tx on early calls).
    const slot = await client.connection.getSlot("confirmed");
    const chainTime = await client.connection.getBlockTime(slot);
    if (chainTime !== null && chainTime < before.endTs.toNumber()) {
      throw new SettlementError(`chain time ${chainTime} < market endTs ${before.endTs.toNumber()}`, "market_not_expired", true);
    }

    // Same instructions as client.send.resolveMarket (CU.DEFAULT budget + resolveMarket),
    // signed here so the signature can be persisted before broadcast.
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: CU.DEFAULT }),
      await client.ix.resolveMarket({ signer: authority.publicKey, market, side }),
    );
    const { blockhash, lastValidBlockHeight } = await client.connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = authority.publicKey;
    tx.sign(authority);
    const signature = bs58.encode(tx.signature!);
    rec = saveRecord(
      transition(
        { ...rec, settlement: { side, signature, submittedAt: new Date().toISOString(), lastValidBlockHeight, confirmedAt: null, confirmedSlot: null, onChain: null, error: null } },
        "settlement_submitted",
        `resolveMarket(${side}) signed: ${signature}`,
      ),
    );

    try {
      await client.connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
      const conf = await client.connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      if (conf.value.err) throw new Error(`transaction error ${JSON.stringify(conf.value.err)}`);
    } catch (e) {
      const mapped = mapAnchorError(e);
      const msg = mapped ? `${mapped.name} (${mapped.code})` : e instanceof Error ? e.message.split("\n")[0] : String(e);
      rec = saveRecord(transition({ ...rec, settlement: { ...rec.settlement!, error: msg } }, "oracle_evidence_verified", `settlement failed: ${msg}`));
      throw new SettlementError(`resolveMarket failed: ${msg}`, mapped?.code === 6003 ? "market_not_expired" : "tx_failed", mapped?.code === 6003);
    }
    const st = await client.connection.getSignatureStatus(signature, { searchTransactionHistory: true });
    rec = saveRecord(
      transition(
        { ...rec, settlement: { ...rec.settlement!, confirmedAt: new Date().toISOString(), confirmedSlot: st.value?.slot ?? null } },
        "settlement_confirmed",
        `confirmed (${st.value?.confirmationStatus ?? "confirmed"}) at slot ${st.value?.slot}`,
      ),
    );
    return finalize(signature, "on-chain market resolved with matching winning side; winners can claim");
  });
}
