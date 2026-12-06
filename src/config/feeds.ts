/**
 * ORACLEX price-feed registry (Pyth) — DEVNET ONLY.
 *
 * Isomorphic, no secrets. Every field carries an explicit verification status.
 *
 * Two different Pyth ID spaces exist — do not mix them:
 *   - `feedId` (32-byte hex): Pyth Core / Hermes / Solana Receiver / push-oracle accounts.
 *   - `proFeedId` (small integer, "pyth_lazer_id"): Pyth Pro (Lazer) only.
 *
 * Timestamp units differ too:
 *   - Pyth Core `PriceUpdateV2.priceMessage.publishTime`: i64 UNIX SECONDS (used here).
 *   - Pyth Pro payload `timestampUs` / `feedUpdateTimestamp`: MICROSECONDS.
 *
 * Price decoding: value = price × 10^exponent (exponent = -8 for all three feeds).
 * "Scaled" prices in ORACLEX are the raw integer mantissa at that exponent
 * (e.g. $57.13969852 → 5713969852n), kept as bigint / decimal string.
 */

/** Pyth Push Oracle program (default deployment; executable on devnet, verified by `pnpm recon`). */
export const PYTH_PUSH_ORACLE_PROGRAM_ID = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT";
/** Pyth Solana Receiver program — owner of the PriceUpdateV2 price accounts below. */
export const PYTH_RECEIVER_PROGRAM_ID = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
/** Shard 0 = Pyth-sponsored push feeds. */
export const PYTH_SPONSORED_SHARD_ID = 0;
export const PYTH_EXPONENT = -8 as const;

/** Pyth Pro (Lazer) on-chain verifier (docs.pyth.network/pro/use-prices-on-blockchain/solana). */
export const PYTH_PRO_SOLANA = {
  program: "pytd2yyk641x7ak7mkaasSJVXh6YYZnC7wTmtgAyxPt",
  storage: "3rdJbqfnagQ4yx9HXJViD4zc4xpiSqmFsKpPuSCQVyQL",
  treasury: "Gx4MBPb1vqZLJajZmsKLg8fGw9ErhoKsR8LeKcCKFyak",
  /** UNVERIFIED: docs do not say whether these are deployed on devnet. Not used. */
  devnetDeployment: "unverified",
} as const;

export type VerificationStatus =
  | { status: "verified"; how: string; on: string }
  | { status: "unverified"; reason: string };

export const FEED_KEYS = ["SOL_USD", "BTC_USD", "ETH_USD"] as const;
export type FeedKey = (typeof FEED_KEYS)[number];

export interface FeedConfig {
  key: FeedKey;
  symbol: `Crypto.${string}/USD`;
  /** Short display label, e.g. "SOL/USD". */
  label: string;
  /** Pyth Core feed id: 32 bytes as 64 lowercase hex chars, no 0x. */
  feedId: string;
  feedIdStatus: VerificationStatus;
  /** Pyth Pro (Lazer) numeric id — informational, not used on-chain. */
  proFeedId: number;
  exponent: typeof PYTH_EXPONENT;
  /**
   * Devnet Pyth Receiver PriceUpdateV2 account (shard-0 push feed)
   * = getPriceFeedAccountForProgram(0, feedId, PYTH_PUSH_ORACLE_PROGRAM_ID).
   */
  devnetPriceAccount: string;
  devnetPriceAccountStatus: VerificationStatus;
  /**
   * Max age (seconds) of a Pyth price accepted for resolution ON DEVNET.
   * These are DEVNET PUSH-CADENCE LIMITS, not product-quality bounds: sponsored
   * devnet push feeds update on their own schedule. Observed on 2026-12-06:
   * SOL 18–19 s, BTC 51–77 s, ETH 4,243–4,282 s. Tighten for any production use.
   */
  maxStalenessSeconds: number;
}

const VERIFIED_ON = "2026-12-06";
const ID_SOURCES =
  "matched in GET hermes.pyth.network/v2/price_feeds AND GET pyth.dourolabs.app/v1/symbols (hermes_id)";
const ACCOUNT_SOURCE =
  "pnpm recon: derived shard-0 PDA == this constant; account exists on devnet, owner = Pyth Receiver, decoded PriceUpdateV2 feedId + exponent match, verificationLevel = Full";

export const FEEDS: Readonly<Record<FeedKey, FeedConfig>> = Object.freeze({
  SOL_USD: {
    key: "SOL_USD",
    symbol: "Crypto.SOL/USD",
    label: "SOL/USD",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    feedIdStatus: { status: "verified", how: ID_SOURCES, on: VERIFIED_ON },
    proFeedId: 6,
    exponent: PYTH_EXPONENT,
    devnetPriceAccount: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    devnetPriceAccountStatus: { status: "verified", how: ACCOUNT_SOURCE, on: VERIFIED_ON },
    maxStalenessSeconds: 120,
  },
  BTC_USD: {
    key: "BTC_USD",
    symbol: "Crypto.BTC/USD",
    label: "BTC/USD",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    feedIdStatus: {
      status: "verified",
      how: `${ID_SOURCES}; also quoted in docs.pyth.network/pro/use-prices-on-blockchain/solana`,
      on: VERIFIED_ON,
    },
    proFeedId: 1,
    exponent: PYTH_EXPONENT,
    devnetPriceAccount: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    devnetPriceAccountStatus: { status: "verified", how: ACCOUNT_SOURCE, on: VERIFIED_ON },
    maxStalenessSeconds: 120,
  },
  ETH_USD: {
    key: "ETH_USD",
    symbol: "Crypto.ETH/USD",
    label: "ETH/USD",
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    feedIdStatus: { status: "verified", how: ID_SOURCES, on: VERIFIED_ON },
    proFeedId: 2,
    exponent: PYTH_EXPONENT,
    devnetPriceAccount: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    devnetPriceAccountStatus: { status: "verified", how: ACCOUNT_SOURCE, on: VERIFIED_ON },
    // Devnet ETH push feed was ~70 min old when observed; 2 h bound tolerates that cadence.
    maxStalenessSeconds: 7200,
  },
});

export const FEED_LIST: readonly FeedConfig[] = FEED_KEYS.map((k) => FEEDS[k]);

export function isFeedKey(v: string): v is FeedKey {
  return (FEED_KEYS as readonly string[]).includes(v);
}

export function getFeed(key: FeedKey): FeedConfig {
  return FEEDS[key];
}

export function getFeedById(feedIdHex: string): FeedConfig | undefined {
  const id = feedIdHex.toLowerCase().replace(/^0x/, "");
  return FEED_LIST.find((f) => f.feedId === id);
}

/** 32-byte feed id as bytes. */
export function feedIdBytes(feed: FeedConfig): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(feed.feedId.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Display-only conversion. Keep bigint for anything that settles a market. */
export function pythToNumber(price: bigint, exponent: number): number {
  return Number(price) * 10 ** exponent;
}

/** Exact decimal string for a scaled Pyth integer, e.g. (5713969852n, -8) → "57.13969852". */
export function formatScaledPrice(price: bigint, exponent: number): string {
  if (exponent >= 0) return (price * 10n ** BigInt(exponent)).toString();
  const neg = price < 0n;
  const abs = (neg ? -price : price).toString().padStart(-exponent + 1, "0");
  const int = abs.slice(0, abs.length + exponent);
  const frac = abs.slice(abs.length + exponent).replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

/** Exact parse of a human decimal price into the feed's scaled integer (throws if too precise). */
export function parseScaledPrice(human: string, exponent: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(human.trim());
  if (!m) throw new Error(`invalid price "${human}"`);
  const decimals = -exponent;
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`price "${human}" has more than ${decimals} decimals`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}
