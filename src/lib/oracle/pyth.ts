/**
 * Pyth Receiver (devnet push feed) reader + decoder.
 *
 * PRIMARY, deterministic path: the on-chain PriceUpdateV2 account owned by the
 * Pyth Receiver program. No API key needed. A capture is an `OracleSnapshot`:
 * the RAW account bytes + owner + slot + observation time. The engine re-decodes
 * the bytes itself, so stored evidence can be re-verified bit-for-bit later.
 *
 * OPTIONAL telemetry path: Hermes (requires PYTH_API_KEY; hermes.pyth.network
 * returned 401 without one on 2026-12-06). Never used to resolve a market.
 *
 * PriceUpdateV2 layout (@pythnetwork/pyth-solana-receiver@0.17.0 IDL):
 *   disc[8] | writeAuthority[32] | verificationLevel (Partial{u8}=tag 0 | Full=tag 1)
 *   | feedId[32] | price i64 | conf u64 | exponent i32 | publishTime i64 (unix s)
 *   | prevPublishTime i64 | emaPrice i64 | emaConf u64 | postedSlot u64
 */
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import { type Connection, PublicKey } from "@solana/web3.js";

import { type FeedConfig, PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_RECEIVER_PROGRAM_ID, PYTH_SPONSORED_SHARD_ID } from "@/config/feeds";

/** sha256("account:PriceUpdateV2")[0..8] */
export const PRICE_UPDATE_V2_DISCRIMINATOR = Uint8Array.from([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);

export type VerificationLevel = { kind: "Full" } | { kind: "Partial"; numSignatures: number };

export interface PriceUpdateV2 {
  writeAuthority: string;
  verificationLevel: VerificationLevel;
  /** 64 lowercase hex chars (32 bytes). */
  feedId: string;
  price: bigint;
  conf: bigint;
  exponent: number;
  /** Unix SECONDS (i64). */
  publishTime: bigint;
  prevPublishTime: bigint;
  emaPrice: bigint;
  emaConf: bigint;
  postedSlot: bigint;
}

export class PriceUpdateDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceUpdateDecodeError";
  }
}

/** Strict decoder: checks discriminator and exact minimum length. Throws PriceUpdateDecodeError. */
export function decodePriceUpdateV2(data: Uint8Array): PriceUpdateV2 {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length < 8 || !PRICE_UPDATE_V2_DISCRIMINATOR.every((b, i) => buf[i] === b)) {
    throw new PriceUpdateDecodeError("discriminator is not PriceUpdateV2");
  }
  let o = 8;
  const need = (n: number) => {
    if (buf.length < o + n) throw new PriceUpdateDecodeError(`account data truncated at offset ${o}`);
  };
  need(33);
  const writeAuthority = new PublicKey(buf.subarray(o, o + 32)).toBase58();
  o += 32;
  const tag = buf.readUInt8(o++);
  let verificationLevel: VerificationLevel;
  if (tag === 0) {
    need(1);
    verificationLevel = { kind: "Partial", numSignatures: buf.readUInt8(o++) };
  } else if (tag === 1) verificationLevel = { kind: "Full" };
  else throw new PriceUpdateDecodeError(`unknown VerificationLevel tag ${tag}`);
  need(32 + 8 + 8 + 4 + 8 + 8 + 8 + 8 + 8);
  const feedId = buf.subarray(o, o + 32).toString("hex");
  o += 32;
  const price = buf.readBigInt64LE(o);
  const conf = buf.readBigUInt64LE(o + 8);
  const exponent = buf.readInt32LE(o + 16);
  const publishTime = buf.readBigInt64LE(o + 20);
  const prevPublishTime = buf.readBigInt64LE(o + 28);
  const emaPrice = buf.readBigInt64LE(o + 36);
  const emaConf = buf.readBigUInt64LE(o + 44);
  const postedSlot = buf.readBigUInt64LE(o + 52);
  return { writeAuthority, verificationLevel, feedId, price, conf, exponent, publishTime, prevPublishTime, emaPrice, emaConf, postedSlot };
}

/** Raw, re-verifiable capture of a Pyth Receiver account. */
export interface OracleSnapshot {
  source: "pyth_receiver_onchain";
  feedKey: FeedConfig["key"];
  account: string;
  owner: string;
  dataBase64: string;
  /** RPC context slot of the read. */
  slot: number;
  /** Unix seconds at observation: block time of `slot` when available, else server clock. */
  observedAt: number;
  observedAtSource: "block_time" | "server_clock";
  serverClock: number;
}

/** Shard-0 push account for a feed, derived with the official SDK (must equal the config constant). */
export function deriveFeedAccount(feed: FeedConfig): PublicKey {
  return getPriceFeedAccountForProgram(PYTH_SPONSORED_SHARD_ID, feed.feedId, new PublicKey(PYTH_PUSH_ORACLE_PROGRAM_ID));
}

/**
 * Read the feed's Receiver account and return a raw snapshot (no validation —
 * that is the engine's job). Throws only on RPC failure / missing account.
 */
export async function captureSnapshot(connection: Connection, feed: FeedConfig): Promise<OracleSnapshot> {
  const derived = deriveFeedAccount(feed).toBase58();
  if (derived !== feed.devnetPriceAccount) {
    throw new Error(`${feed.label}: derived account ${derived} != configured ${feed.devnetPriceAccount}`);
  }
  const res = await connection.getAccountInfoAndContext(new PublicKey(feed.devnetPriceAccount), "confirmed");
  const serverClock = Math.floor(Date.now() / 1000);
  if (!res.value) throw new Error(`${feed.label}: price account ${feed.devnetPriceAccount} not found on devnet`);
  let observedAt = serverClock;
  let observedAtSource: OracleSnapshot["observedAtSource"] = "server_clock";
  try {
    const bt = await connection.getBlockTime(res.context.slot);
    if (bt !== null) {
      observedAt = bt;
      observedAtSource = "block_time";
    }
  } catch {
    // very recent slots may not have a block time yet → server clock (recorded as such)
  }
  return {
    source: "pyth_receiver_onchain",
    feedKey: feed.key,
    account: feed.devnetPriceAccount,
    owner: res.value.owner.toBase58(),
    dataBase64: res.value.data.toString("base64"),
    slot: res.context.slot,
    observedAt,
    observedAtSource,
    serverClock,
  };
}

/** JSON-safe projection of a decoded update (bigints → strings). */
export function serializeUpdate(u: PriceUpdateV2) {
  return {
    writeAuthority: u.writeAuthority,
    verificationLevel: u.verificationLevel,
    feedId: u.feedId,
    price: u.price.toString(),
    conf: u.conf.toString(),
    exponent: u.exponent,
    publishTime: u.publishTime.toString(),
    prevPublishTime: u.prevPublishTime.toString(),
    emaPrice: u.emaPrice.toString(),
    emaConf: u.emaConf.toString(),
    postedSlot: u.postedSlot.toString(),
  };
}

// ───────────────────────────── telemetry (display only) ─────────────────────────────

export interface PushPriceReading {
  feed: FeedConfig;
  account: string;
  update: PriceUpdateV2;
  ageSeconds: number;
  withinStaleness: boolean;
  /** conf / |price| in whole basis points (integer division). */
  confidenceBps: bigint;
}

/** Read several feeds in ONE RPC call (telemetry / thresholds; not settlement evidence). */
export async function readPushPrices(connection: Connection, feeds: readonly FeedConfig[]): Promise<PushPriceReading[]> {
  const keys = feeds.map((f) => new PublicKey(f.devnetPriceAccount));
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  const now = BigInt(Math.floor(Date.now() / 1000));
  return feeds.map((feed, i) => {
    const info = infos[i];
    if (!info) throw new Error(`${feed.label}: price account ${feed.devnetPriceAccount} not found`);
    if (info.owner.toBase58() !== PYTH_RECEIVER_PROGRAM_ID) throw new Error(`${feed.label}: owner is not the Pyth Receiver`);
    const update = decodePriceUpdateV2(info.data);
    if (update.feedId !== feed.feedId) throw new Error(`${feed.label}: feedId mismatch`);
    if (update.exponent !== feed.exponent) throw new Error(`${feed.label}: exponent mismatch`);
    const age = now - update.publishTime;
    const abs = update.price < 0n ? -update.price : update.price;
    return {
      feed,
      account: feed.devnetPriceAccount,
      update,
      ageSeconds: Number(age),
      withinStaleness: age <= BigInt(feed.maxStalenessSeconds),
      confidenceBps: abs === 0n ? -1n : (update.conf * 10_000n) / abs,
    };
  });
}

/**
 * OPTIONAL Hermes latest price (telemetry only). Returns null when no API key.
 * UNVERIFIED: the exact auth header for the keyed Hermes endpoint is not
 * confirmed by the docs we read; Bearer is sent. Never used for settlement.
 */
export async function readHermesLatest(
  feed: FeedConfig,
  apiKey: string | null,
  baseUrl = "https://hermes.pyth.network",
): Promise<null | { ok: true; price: string; conf: string; expo: number; publishTime: number } | { ok: false; status: number }> {
  if (!apiKey) return null;
  const res = await fetch(`${baseUrl}/v2/updates/price/latest?ids%5B%5D=0x${feed.feedId}&parsed=true`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) return { ok: false, status: res.status };
  const body = (await res.json()) as { parsed?: { price: { price: string; conf: string; expo: number; publish_time: number } }[] };
  const p = body.parsed?.[0]?.price;
  if (!p) return { ok: false, status: 502 };
  return { ok: true, price: p.price, conf: p.conf, expo: p.expo, publishTime: p.publish_time };
}
