/**
 * ORACLEX devnet burner wallet (client-side).
 *
 * Adapted from the official pm-AMM burner kit (predict-pm-amm.dev/burner/burner.ts,
 * fetched 2026-12-06) with ORACLEX rules:
 *   - DEVNET ONLY. The secret key lives in localStorage under a namespaced key.
 *   - The secret key is NEVER sent anywhere: the only network calls are the
 *     public faucet (receives the PUBLIC key only) and Solana devnet JSON-RPC.
 *     No function in this module accepts a URL for our own backend.
 *   - Balances (SOL, mUSDC, YES/NO outcome tokens) are read directly from devnet RPC.
 *
 * Storage access is injectable so scripts/tests can use an in-memory store.
 */
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, unpackAccount } from "@solana/spl-token";
import { type Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

import { CLUSTER, DEVNET_USDC_MINT, PREDICT_FAUCET_URL } from "@/config/network";
import { assertDevnetConnection } from "@/lib/predict/client";
import { type MicroShares, type MicroUsdc, microShares, microUsdc } from "@/lib/predict/quotes";

/** Namespaced per app + cluster + schema version, so other apps on localhost don't collide. */
export const BURNER_STORAGE_KEY = `oraclex:${CLUSTER}:burner:v1`;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): KeyValueStorage {
  if (typeof window === "undefined" || !window.localStorage) {
    throw new Error("burner storage is browser-only; pass a KeyValueStorage explicitly outside the browser");
  }
  return window.localStorage;
}

/** In-memory storage for scripts and tests. */
export function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

// ───────────────────────────── keypair lifecycle ─────────────────────────────

export function loadOrCreateBurner(storage: KeyValueStorage = browserStorage(), key = BURNER_STORAGE_KEY): Keypair {
  const saved = storage.getItem(key);
  if (saved) {
    try {
      return Keypair.fromSecretKey(bs58.decode(saved));
    } catch {
      // corrupted entry → replace below
    }
  }
  const kp = Keypair.generate();
  storage.setItem(key, bs58.encode(kp.secretKey));
  return kp;
}

/** Base58 secret for a user-initiated "export wallet" action ONLY (importable into Phantom). */
export function exportBurnerSecret(storage: KeyValueStorage = browserStorage(), key = BURNER_STORAGE_KEY): string | null {
  return storage.getItem(key);
}

export function importBurnerSecret(secretBase58: string, storage: KeyValueStorage = browserStorage(), key = BURNER_STORAGE_KEY): Keypair {
  const kp = Keypair.fromSecretKey(bs58.decode(secretBase58.trim()));
  storage.setItem(key, bs58.encode(kp.secretKey));
  return kp;
}

export function resetBurner(storage: KeyValueStorage = browserStorage(), key = BURNER_STORAGE_KEY): void {
  storage.removeItem(key);
}

// ───────────────────────────── funding ─────────────────────────────

export type FaucetRole = "player" | "builder";

export type FaucetResult =
  | { ok: true; signature: string; usdc: number; sol: number }
  | { ok: false; status: number | null; reason: string; retryAfterSecs?: number };

/**
 * Request test mUSDC (+ a little devnet SOL) from the PREDICT faucet.
 * Sends ONLY `{ wallet: <public key>, role? }`. Never throws.
 *   role "player"  → 1,000 mUSDC + 0.02 SOL (burner README)
 *   role "builder" → request without a role (hackathon.md: 1,000 mUSDC, SOL drip if low)
 */
export async function requestFaucet(connection: Connection, owner: PublicKey, role: FaucetRole = "player"): Promise<FaucetResult> {
  try {
    await assertDevnetConnection(connection);
    const body: Record<string, string> = { wallet: owner.toBase58() };
    if (role === "player") body.role = "player";
    const res = await fetch(PREDICT_FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { signature?: string; amount?: number; sol?: number; error?: string };
    if (!res.ok || !json.signature) {
      const retry = Number(res.headers.get("Retry-After")) || undefined;
      return { ok: false, status: res.status, reason: json.error ?? `faucet HTTP ${res.status}`, retryAfterSecs: retry };
    }
    await connection.confirmTransaction(json.signature, "confirmed");
    return { ok: true, signature: json.signature, usdc: json.amount ?? 0, sol: json.sol ?? 0 };
  } catch (e) {
    return { ok: false, status: null, reason: `faucet unreachable (${e instanceof Error ? e.message : String(e)})` };
  }
}

export type AirdropResult = { ok: true; signature: string; lamports: number } | { ok: false; reason: string };

/** Devnet SOL airdrop fallback (public airdrops are rate-limited per IP and often dry). Never throws. */
export async function requestSolAirdrop(connection: Connection, owner: PublicKey, sol = 0.5): Promise<AirdropResult> {
  try {
    await assertDevnetConnection(connection);
    const lamports = Math.round(sol * LAMPORTS_PER_SOL);
    const signature = await connection.requestAirdrop(owner, lamports);
    const latest = await connection.getLatestBlockhash("confirmed");
    await connection.confirmTransaction({ signature, ...latest }, "confirmed");
    return { ok: true, signature, lamports };
  } catch (e) {
    return { ok: false, reason: (e instanceof Error ? e.message : String(e)).split("\n")[0] };
  }
}

// ───────────────────────────── balances ─────────────────────────────

export interface OutcomeMints {
  /** Market id or PDA, echoed back for convenience. */
  market: string;
  yesMint: string;
  noMint: string;
}

export interface BurnerBalances {
  lamports: bigint;
  sol: number;
  usdcMicro: MicroUsdc;
  positions: { market: string; yesMicro: MicroShares; noMicro: MicroShares }[];
  slot: number;
}

/**
 * SOL + mUSDC + YES/NO balances in ONE getMultipleAccountsInfo call
 * (owner account + mUSDC ATA + 2 ATAs per market; ≤ 100 accounts).
 */
export async function getBurnerBalances(connection: Connection, owner: PublicKey, markets: readonly OutcomeMints[] = []): Promise<BurnerBalances> {
  const usdcMint = new PublicKey(DEVNET_USDC_MINT);
  const atas = [
    getAssociatedTokenAddressSync(usdcMint, owner),
    ...markets.flatMap((m) => [
      getAssociatedTokenAddressSync(new PublicKey(m.yesMint), owner),
      getAssociatedTokenAddressSync(new PublicKey(m.noMint), owner),
    ]),
  ];
  const keys = [owner, ...atas];
  if (keys.length > 100) throw new RangeError("too many markets for one balance call (max 49)");
  const { context, value } = await connection.getMultipleAccountsInfoAndContext(keys, "confirmed");
  const amount = (i: number): bigint => {
    const info = value[i];
    return info ? unpackAccount(keys[i], info, info.owner).amount : 0n;
  };
  const lamports = BigInt(value[0]?.lamports ?? 0);
  return {
    lamports,
    sol: Number(lamports) / LAMPORTS_PER_SOL,
    usdcMicro: microUsdc(amount(1)),
    positions: markets.map((m, i) => ({ market: m.market, yesMicro: microShares(amount(2 + 2 * i)), noMicro: microShares(amount(3 + 2 * i)) })),
    slot: context.slot,
  };
}

/** Below these, `ensureBurnerFunded` asks for a top-up. */
export const LOW_BALANCE = { lamports: 3_000_000n, usdcMicro: 10_000_000n } as const;

export interface EnsureFundedResult {
  before: BurnerBalances;
  after: BurnerBalances;
  faucet: FaucetResult | null;
  airdrop: AirdropResult | null;
}

/** Faucet first; SOL airdrop fallback if SOL is still below the floor. */
export async function ensureBurnerFunded(
  connection: Connection,
  owner: PublicKey,
  opts: { role?: FaucetRole; minLamports?: bigint; minUsdcMicro?: bigint; airdropSol?: number } = {},
): Promise<EnsureFundedResult> {
  const minLamports = opts.minLamports ?? LOW_BALANCE.lamports;
  const minUsdc = opts.minUsdcMicro ?? LOW_BALANCE.usdcMicro;
  const before = await getBurnerBalances(connection, owner);
  let faucet: FaucetResult | null = null;
  let airdrop: AirdropResult | null = null;
  if (before.lamports < minLamports || before.usdcMicro < minUsdc) {
    faucet = await requestFaucet(connection, owner, opts.role ?? "player");
  }
  let after = faucet?.ok ? await getBurnerBalances(connection, owner) : before;
  if (after.lamports < minLamports) {
    airdrop = await requestSolAirdrop(connection, owner, opts.airdropSol ?? 0.5);
    if (airdrop.ok) after = await getBurnerBalances(connection, owner);
  }
  return { before, after, faucet, airdrop };
}

/** Idempotent ATA-create instructions for a market's YES + NO mints (for raw `ix.swap` paths). */
export function outcomeAtaInstructions(payer: PublicKey, owner: PublicKey, m: OutcomeMints) {
  return [m.yesMint, m.noMint].map((mint) =>
    createAssociatedTokenAccountIdempotentInstruction(payer, getAssociatedTokenAddressSync(new PublicKey(mint), owner), owner, new PublicKey(mint)),
  );
}
