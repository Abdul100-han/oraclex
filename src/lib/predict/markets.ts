/**
 * ORACLEX market registry + targeted live reads.
 *
 * Why a registry: devnet holds 9,300+ pm-AMM Market accounts (~4 MB); calling
 * `fetchAllMarkets()` on a request path is forbidden. ORACLEX-created markets
 * are recorded in `data/oraclex-markets.json` (tracked in git, NO secrets)
 * together with their IMMUTABLE resolution rules, and live state is read per
 * market with ONE batched `getMultipleAccountsInfo` (market + its collateral vault).
 *
 * Server/script only (uses node:fs + node:crypto). Never import from client components.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { poolValue } from "@pm-amm/sdk/math";
import { unpackAccount } from "@solana/spl-token";
import { type AccountInfo, PublicKey } from "@solana/web3.js";
import { z } from "zod";

import { FEED_KEYS, FEEDS, PYTH_EXPONENT } from "@/config/feeds";
import { CLUSTER, DEVNET_USDC_MINT, PREDICT_PROGRAM_ID } from "@/config/network";
import type { EngineRules } from "@/lib/oracle/engine";
import { marketState } from "@/lib/pm-amm/pm-amm-helpers";

/** Statically scoped to data/ so Next's file tracing includes only this file. */
export const registryPath = () => path.join(process.cwd(), "data", "oraclex-markets.json");

// ───────────────────────────── schema ─────────────────────────────

const Base58Pubkey = z.string().refine((s) => {
  try {
    return new PublicKey(s).toBase58() === s;
  } catch {
    return false;
  }
}, "invalid base58 public key");
const DecimalBigint = z.string().regex(/^\d+$/, "must be a non-negative integer string");

export const COMPARATORS = ["gt", "gte", "lt", "lte"] as const;
export type Comparator = (typeof COMPARATORS)[number];

/**
 * Immutable resolution rules (consumed by the Phase 2 resolver).
 * Semantics (implemented by src/lib/oracle/engine.ts): the market resolves YES iff
 * the first valid Pyth Receiver observation for `feedId` with publishTime in
 * [targetTimestamp − preWindowSeconds, targetTimestamp + observationWindowSeconds],
 * no older than `maxStalenessSeconds` when observed and with conf/price ≤
 * `maxConfidenceBps`, satisfies `price <comparator> thresholdPriceScaled`.
 */
export const ResolutionRulesSchema = z
  .object({
    question: z.string().min(1).max(280),
    asset: z.enum(FEED_KEYS),
    feedId: z.string().regex(/^[0-9a-f]{64}$/),
    priceAccount: Base58Pubkey,
    exponent: z.literal(PYTH_EXPONENT),
    /** Unix seconds. Equals the on-chain market `endTs` (trading stops at the target). */
    targetTimestamp: z.number().int().positive(),
    /** POST-target window (seconds): evidence publishTime ≤ targetTimestamp + this. */
    observationWindowSeconds: z.number().int().min(1).max(86_400),
    /**
     * Optional PRE-target window (seconds): evidence publishTime ≥ targetTimestamp − this.
     * Absent = 0. Optional so rulesHash of entries created before this field stays valid.
     */
    preWindowSeconds: z.number().int().min(0).max(3_600).optional(),
    comparator: z.enum(COMPARATORS),
    /** Price mantissa at `exponent` (e.g. "5713969852" = $57.13969852). */
    thresholdPriceScaled: DecimalBigint,
    maxStalenessSeconds: z.number().int().min(1),
    maxConfidenceBps: z.number().int().min(1).max(10_000),
  })
  .strict()
  .superRefine((r, ctx) => {
    const feed = FEEDS[r.asset];
    if (r.feedId !== feed.feedId) ctx.addIssue({ code: "custom", path: ["feedId"], message: `feedId != ${feed.label} feed` });
    if (r.priceAccount !== feed.devnetPriceAccount)
      ctx.addIssue({ code: "custom", path: ["priceAccount"], message: `priceAccount != ${feed.label} devnet account` });
  });
export type ResolutionRules = z.infer<typeof ResolutionRulesSchema>;

export const RegistryEntrySchema = z
  .object({
    /** Public id used in URLs: the on-chain numeric marketId as a decimal string. */
    id: z.string().regex(/^\d+$/),
    marketPda: Base58Pubkey,
    marketId: z.string().regex(/^\d+$/),
    yesMint: Base58Pubkey,
    noMint: Base58Pubkey,
    vault: Base58Pubkey,
    authority: Base58Pubkey,
    /** On-chain market name (≤ 64 bytes) — the question may be longer. */
    onChainName: z.string().min(1),
    initialPriceBps: z.number().int().min(100).max(9_900),
    seedLiquidityMicroUsdc: DecimalBigint,
    createdAt: z.string().datetime(),
    createTx: z.string().min(32),
    rules: ResolutionRulesSchema,
    /** sha256 of the canonical JSON of `rules` — detects any later edit. */
    rulesHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type RegistryEntry = z.infer<typeof RegistryEntrySchema>;

export const RegistrySchema = z
  .object({
    version: z.literal(1),
    network: z.literal(CLUSTER),
    programId: z.literal(PREDICT_PROGRAM_ID),
    collateralMint: z.literal(DEVNET_USDC_MINT),
    markets: z.array(RegistryEntrySchema),
  })
  .strict()
  .superRefine((reg, ctx) => {
    const seen = new Set<string>();
    reg.markets.forEach((m, i) => {
      if (seen.has(m.id) || seen.has(m.marketPda)) ctx.addIssue({ code: "custom", path: ["markets", i], message: "duplicate market" });
      seen.add(m.id).add(m.marketPda);
      if (hashRules(m.rules) !== m.rulesHash)
        ctx.addIssue({ code: "custom", path: ["markets", i, "rulesHash"], message: "rulesHash mismatch: rules were edited" });
    });
  });
export type Registry = z.infer<typeof RegistrySchema>;

/** Registry rules → engine rules (explicit pre/post windows). */
export function engineRulesFrom(r: ResolutionRules): EngineRules {
  return {
    asset: r.asset,
    feedId: r.feedId,
    priceAccount: r.priceAccount,
    exponent: r.exponent,
    targetTimestamp: r.targetTimestamp,
    preWindowSeconds: r.preWindowSeconds ?? 0,
    postWindowSeconds: r.observationWindowSeconds,
    comparator: r.comparator,
    thresholdPriceScaled: r.thresholdPriceScaled,
    maxStalenessSeconds: r.maxStalenessSeconds,
    maxConfidenceBps: r.maxConfidenceBps,
  };
}

// ───────────────────────────── hashing ─────────────────────────────

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export function hashRules(rules: ResolutionRules): string {
  return createHash("sha256").update(canonicalJson(rules)).digest("hex");
}

// ───────────────────────────── registry I/O ─────────────────────────────

export function emptyRegistry(): Registry {
  return { version: 1, network: CLUSTER, programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_USDC_MINT, markets: [] };
}

/** Read + validate the registry. Missing file → empty registry. Invalid file → throws. */
export function loadRegistry(): Registry {
  // Path literal kept inline so Next's file tracing scopes it to data/ (not the whole project).
  if (!existsSync(path.join(process.cwd(), "data", "oraclex-markets.json"))) return emptyRegistry();
  return RegistrySchema.parse(JSON.parse(readFileSync(path.join(process.cwd(), "data", "oraclex-markets.json"), "utf8")));
}

/**
 * Append a market (append-only: existing entries are never modified).
 * Atomic write via temp file + rename. Scripts only — not for request paths.
 */
export function appendRegistryEntry(entry: Omit<RegistryEntry, "rulesHash">): RegistryEntry {
  const file = registryPath();
  const full = RegistryEntrySchema.parse({ ...entry, rulesHash: hashRules(ResolutionRulesSchema.parse(entry.rules)) });
  const reg = loadRegistry();
  if (reg.markets.some((m) => m.id === full.id || m.marketPda === full.marketPda)) {
    throw new Error(`market ${full.id} already in registry (entries are immutable)`);
  }
  const next = RegistrySchema.parse({ ...reg, markets: [...reg.markets, full] });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
  return full;
}

export function findRegistryEntry(reg: Registry, idOrPda: string): RegistryEntry | undefined {
  return reg.markets.find((m) => m.id === idOrPda || m.marketPda === idOrPda);
}

// ───────────────────────────── live reads ─────────────────────────────

export interface LiveMarketData {
  account: MarketAccount | null;
  /** mUSDC held by the market's collateral vault (micro), null if vault missing. */
  vaultMicroUsdc: bigint | null;
}

const MAX_ACCOUNTS_PER_CALL = 100;

/**
 * Fetch market accounts AND their collateral vaults for `entries` using
 * getMultipleAccountsInfo (≤ 100 keys per call → ceil(2n/100) RPC calls).
 */
export async function fetchLiveMarkets(client: PmAmmClient, entries: readonly RegistryEntry[]): Promise<LiveMarketData[]> {
  const keys = entries.flatMap((e) => [new PublicKey(e.marketPda), new PublicKey(e.vault)]);
  const infos: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += MAX_ACCOUNTS_PER_CALL) {
    infos.push(...(await client.connection.getMultipleAccountsInfo(keys.slice(i, i + MAX_ACCOUNTS_PER_CALL), "confirmed")));
  }
  return entries.map((e, i) => {
    const mInfo = infos[2 * i];
    const vInfo = infos[2 * i + 1];
    let account: MarketAccount | null = null;
    if (mInfo && mInfo.owner.equals(client.programId)) {
      account = client.program.coder.accounts.decode<MarketAccount>("market", mInfo.data);
    }
    let vaultMicroUsdc: bigint | null = null;
    if (vInfo) vaultMicroUsdc = unpackAccount(new PublicKey(e.vault), vInfo, vInfo.owner).amount;
    return { account, vaultMicroUsdc };
  });
}

// ───────────────────────────── merged view ─────────────────────────────

export type MarketStatus = "trading" | "awaiting_resolution" | "resolved" | "missing";

export interface MarketView {
  id: string;
  marketPda: string;
  rules: ResolutionRules & { rulesHash: string; feedLabel: string };
  status: MarketStatus;
  winner: "yes" | "no" | null;
  secondsToTarget: number;
  onChain: null | {
    authority: string;
    endTs: number;
    lastAccrualTs: number;
    resolved: boolean;
    winningSide: number;
    /** Reserves rescaled to now (raw 6-dp units, float → rounded string). */
    reserveYes: string;
    reserveNo: string;
    lEff: number;
    totalLpShares: string;
  };
  probabilities: null | { yes: number; no: number };
  liquidity: null | {
    /** Curve pool value V(P) = L_eff·φ(Φ⁻¹(P)) in micro-mUSDC (model value). */
    poolValueMicroUsdc: string;
    /** mUSDC actually locked in the market vault (micro). */
    vaultMicroUsdc: string | null;
  };
  integrity: { ok: boolean; issues: string[] };
  links: { market: string; vault: string };
}

const solscan = (a: string) => `https://solscan.io/account/${a}?cluster=${CLUSTER}`;

export function buildMarketView(entry: RegistryEntry, live: LiveMarketData, now = Math.floor(Date.now() / 1000)): MarketView {
  const issues: string[] = [];
  const rules = { ...entry.rules, rulesHash: entry.rulesHash, feedLabel: FEEDS[entry.rules.asset].label };
  const base = {
    id: entry.id,
    marketPda: entry.marketPda,
    rules,
    secondsToTarget: entry.rules.targetTimestamp - now,
    links: { market: solscan(entry.marketPda), vault: solscan(entry.vault) },
  };
  const m = live.account;
  if (!m) {
    return {
      ...base,
      status: "missing",
      winner: null,
      onChain: null,
      probabilities: null,
      liquidity: null,
      integrity: { ok: false, issues: ["market account not found on devnet"] },
    };
  }
  if (m.authority.toBase58() !== entry.authority) issues.push("on-chain authority != registry authority");
  if (m.collateralMint.toBase58() !== DEVNET_USDC_MINT) issues.push("collateral mint is not devnet mUSDC");
  if (m.endTs.toNumber() !== entry.rules.targetTimestamp) issues.push("on-chain endTs != rules.targetTimestamp");
  if (m.yesMint.toBase58() !== entry.yesMint || m.noMint.toBase58() !== entry.noMint) issues.push("outcome mints differ");

  const st = marketState(m, now);
  const status: MarketStatus = st.resolved ? "resolved" : st.expired ? "awaiting_resolution" : "trading";
  const yes = st.price;
  return {
    ...base,
    status,
    winner: st.winner,
    onChain: {
      authority: m.authority.toBase58(),
      endTs: m.endTs.toNumber(),
      lastAccrualTs: m.lastAccrualTs.toNumber(),
      resolved: m.resolved,
      winningSide: m.winningSide,
      reserveYes: Math.round(st.x).toString(),
      reserveNo: Math.round(st.y).toString(),
      lEff: st.lEff,
      totalLpShares: m.totalLpShares.toString(),
    },
    probabilities: { yes, no: 1 - yes },
    liquidity: {
      poolValueMicroUsdc: st.lEff > 0 && !st.resolved ? Math.round(poolValue(yes, st.lEff)).toString() : "0",
      vaultMicroUsdc: live.vaultMicroUsdc?.toString() ?? null,
    },
    integrity: { ok: issues.length === 0, issues },
  };
}
