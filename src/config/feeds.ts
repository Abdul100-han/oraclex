/**
 * ORACLEX price-feed registry (Pyth) — DEVNET ONLY.
 *
 * Isomorphic, no secrets. Every field carries an explicit verification status
 * so nothing unverified is silently trusted at resolution time.
 *
 * Two different Pyth ID spaces exist — do not mix them:
 *   - `coreFeedId` (32-byte hex): Pyth Core / Hermes / Solana Receiver / push-oracle accounts.
 *   - `proFeedId` (small integer, "pyth_lazer_id"): Pyth Pro (Lazer) websocket + Pro contracts.
 *
 * Timestamp units differ too:
 *   - Pyth Core `PriceUpdateV2.priceMessage.publishTime`: i64 UNIX SECONDS.
 *   - Pyth Pro payload `timestampUs` / `feedUpdateTimestamp`: MICROSECONDS (payload-reference).
 *
 * Price decoding (both): value = price × 10^exponent (exponent is negative, e.g. -8).
 */

/** Pyth Push Oracle program (default deployment; same ID on devnet & mainnet per SDK constants). */
export const PYTH_PUSH_ORACLE_PROGRAM_ID = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT";
/** Pyth Solana Receiver program (default deployment). */
export const PYTH_RECEIVER_PROGRAM_ID = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
/** Shard 0 = Pyth-sponsored push feeds. */
export const PYTH_SPONSORED_SHARD_ID = 0;

/** Pyth Pro (Lazer) on-chain verifier (from docs.pyth.network/pro/use-prices-on-blockchain/solana). */
export const PYTH_PRO_SOLANA = {
  program: "pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt",
  storage: "3rdJbqfnagQ4yx9HXJViD4zc4xpiSqmFsKpPuSCQVyQL",
  treasury: "Gx4MBPb1vqZLJajZmsKLg8fGw9ErhoKsR8LeKcCKFyak",
  /** UNVERIFIED: docs do not say whether these are deployed on devnet. */
  devnetDeployment: "unverified",
} as const;

export type VerificationStatus =
  | { status: "verified"; how: string; on: string }
  | { status: "unverified"; reason: string };

export interface FeedConfig {
  key: "SOL_USD" | "BTC_USD" | "ETH_USD";
  symbol: `Crypto.${string}/USD`;
  /** Pyth Core feed id (hex, no 0x). */
  coreFeedId: string;
  coreFeedIdStatus: VerificationStatus;
  /** Pyth Pro (Lazer) numeric id. */
  proFeedId: number;
  proFeedIdStatus: VerificationStatus;
  /** Expected exponent from Pyth Pro reference data. */
  exponent: number;
  /**
   * Shard-0 push-oracle PriceUpdateV2 account, derived from (shard, coreFeedId).
   * Derivation is deterministic; whether it EXISTS and is FRESH on devnet is
   * checked live by scripts/recon-verify.ts.
   */
  /** Derived shard-0 push account (getPriceFeedAccountForProgram(0, coreFeedId)). */
  devnetPushAccount: string;
  devnetPushAccountStatus: VerificationStatus;
  /**
   * Max age (seconds) of a price accepted for resolution. PLACEHOLDER — product decision pending.
   * UNVERIFIED that devnet push feeds stay within this (ETH was 70 min old on 2026-12-06).
   */
  maxStalenessSecs: number;
}

const BOTH_SOURCES =
  "matched in GET hermes.pyth.network/v2/price_feeds AND GET pyth.dourolabs.app/v1/symbols (hermes_id)";
const PRO_SOURCE = "GET pyth.dourolabs.app/v1/symbols (pyth_lazer_id, exponent)";
const VERIFIED_ON = "2026-12-06";

/**
 * Existence/ownership/feedId/exponent verified on devnet by `pnpm recon` on 2026-12-06
 * (owner = receiver program, verificationLevel = Full).
 * FRESHNESS IS NOT GUARANTEED: observed ages were SOL 18 s, BTC 77 s, ETH 4243 s.
 * Sponsored devnet push cadence is undocumented here → treat as UNVERIFIED for settlement.
 */
const pushVerified: VerificationStatus = {
  status: "verified",
  how: "pnpm recon: getMultipleAccountsInfo on derived shard-0 PDA, decoded PriceUpdateV2",
  on: VERIFIED_ON,
};

export const FEEDS: readonly FeedConfig[] = [
  {
    key: "SOL_USD",
    symbol: "Crypto.SOL/USD",
    coreFeedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    coreFeedIdStatus: { status: "verified", how: BOTH_SOURCES, on: VERIFIED_ON },
    proFeedId: 6,
    proFeedIdStatus: { status: "verified", how: PRO_SOURCE, on: VERIFIED_ON },
    exponent: -8,
    devnetPushAccount: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    devnetPushAccountStatus: pushVerified,
    maxStalenessSecs: 60,
  },
  {
    key: "BTC_USD",
    symbol: "Crypto.BTC/USD",
    coreFeedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    coreFeedIdStatus: {
      status: "verified",
      how: `${BOTH_SOURCES}; also quoted in docs.pyth.network/pro/use-prices-on-blockchain/solana`,
      on: VERIFIED_ON,
    },
    proFeedId: 1,
    proFeedIdStatus: { status: "verified", how: PRO_SOURCE, on: VERIFIED_ON },
    exponent: -8,
    devnetPushAccount: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    devnetPushAccountStatus: pushVerified,
    maxStalenessSecs: 60,
  },
  {
    key: "ETH_USD",
    symbol: "Crypto.ETH/USD",
    coreFeedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    coreFeedIdStatus: { status: "verified", how: BOTH_SOURCES, on: VERIFIED_ON },
    proFeedId: 2,
    proFeedIdStatus: { status: "verified", how: PRO_SOURCE, on: VERIFIED_ON },
    exponent: -8,
    devnetPushAccount: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    devnetPushAccountStatus: pushVerified,
    maxStalenessSecs: 60,
  },
] as const;

export function getFeed(key: FeedConfig["key"]): FeedConfig {
  const f = FEEDS.find((x) => x.key === key);
  if (!f) throw new Error(`unknown feed ${key}`);
  return f;
}

/** Convert a Pyth integer price + exponent to a JS number (display only; keep bigint for settlement). */
export function pythToNumber(price: bigint, exponent: number): number {
  return Number(price) * 10 ** exponent;
}
