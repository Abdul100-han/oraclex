/**
 * Read-only decoder for Pyth Receiver `PriceUpdateV2` accounts (devnet push feeds).
 *
 * Layout from @pythnetwork/pyth-solana-receiver@0.17.0 IDL:
 *   disc[8] | writeAuthority[32] | verificationLevel (enum: Partial{u8}=tag 0 | Full=tag 1)
 *   | feedId[32] | price i64 | conf u64 | exponent i32 | publishTime i64 (unix SECONDS)
 *   | prevPublishTime i64 | emaPrice i64 | emaConf u64 | postedSlot u64
 *
 * This is NOT the resolution engine (Phase 2) — it only reads the current value.
 */
import { type Connection, PublicKey } from "@solana/web3.js";

import { type FeedConfig, PYTH_RECEIVER_PROGRAM_ID } from "@/config/feeds";

/** sha256("account:PriceUpdateV2")[0..8] */
const PRICE_UPDATE_V2_DISCRIMINATOR = Uint8Array.from([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);

export interface PriceUpdateV2 {
  writeAuthority: string;
  verificationLevel: { kind: "Full" } | { kind: "Partial"; numSignatures: number };
  feedId: string;
  price: bigint;
  conf: bigint;
  exponent: number;
  /** Unix seconds. */
  publishTime: bigint;
  prevPublishTime: bigint;
  emaPrice: bigint;
  emaConf: bigint;
  postedSlot: bigint;
}

export function decodePriceUpdateV2(data: Buffer): PriceUpdateV2 {
  if (data.length < 8 || !PRICE_UPDATE_V2_DISCRIMINATOR.every((b, i) => data[i] === b)) {
    throw new Error("not a PriceUpdateV2 account");
  }
  let o = 8;
  const writeAuthority = new PublicKey(data.subarray(o, o + 32)).toBase58();
  o += 32;
  const tag = data.readUInt8(o++);
  let verificationLevel: PriceUpdateV2["verificationLevel"];
  if (tag === 0) verificationLevel = { kind: "Partial", numSignatures: data.readUInt8(o++) };
  else if (tag === 1) verificationLevel = { kind: "Full" };
  else throw new Error(`unknown VerificationLevel tag ${tag}`);
  const feedId = data.subarray(o, o + 32).toString("hex");
  o += 32;
  const price = data.readBigInt64LE(o);
  const conf = data.readBigUInt64LE(o + 8);
  const exponent = data.readInt32LE(o + 16);
  const publishTime = data.readBigInt64LE(o + 20);
  const prevPublishTime = data.readBigInt64LE(o + 28);
  const emaPrice = data.readBigInt64LE(o + 36);
  const emaConf = data.readBigUInt64LE(o + 44);
  const postedSlot = data.readBigUInt64LE(o + 52);
  return { writeAuthority, verificationLevel, feedId, price, conf, exponent, publishTime, prevPublishTime, emaPrice, emaConf, postedSlot };
}

export interface PushPriceReading {
  feed: FeedConfig;
  account: string;
  update: PriceUpdateV2;
  ageSeconds: number;
  withinStaleness: boolean;
  /** conf / |price| in basis points. */
  confidenceBps: number;
}

/** Read and validate the devnet push price accounts for `feeds` in ONE RPC call. */
export async function readPushPrices(connection: Connection, feeds: readonly FeedConfig[]): Promise<PushPriceReading[]> {
  const keys = feeds.map((f) => new PublicKey(f.devnetPriceAccount));
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  const now = Math.floor(Date.now() / 1000);
  return feeds.map((feed, i) => {
    const info = infos[i];
    if (!info) throw new Error(`${feed.label}: price account ${feed.devnetPriceAccount} not found`);
    if (info.owner.toBase58() !== PYTH_RECEIVER_PROGRAM_ID) {
      throw new Error(`${feed.label}: price account owner ${info.owner.toBase58()} is not the Pyth Receiver`);
    }
    const update = decodePriceUpdateV2(info.data);
    if (update.feedId !== feed.feedId) throw new Error(`${feed.label}: feedId mismatch (${update.feedId})`);
    if (update.exponent !== feed.exponent) throw new Error(`${feed.label}: exponent ${update.exponent} != ${feed.exponent}`);
    const ageSeconds = now - Number(update.publishTime);
    const absPrice = update.price < 0n ? -update.price : update.price;
    const confidenceBps = absPrice === 0n ? Infinity : Number((update.conf * 10_000n) / absPrice);
    return {
      feed,
      account: feed.devnetPriceAccount,
      update,
      ageSeconds,
      withinStaleness: ageSeconds <= feed.maxStalenessSeconds,
      confidenceBps,
    };
  });
}
