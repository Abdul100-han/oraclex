/**
 * Devnet gas top-up for browser burner wallets.
 *
 * Why: the PREDICT faucet currently returns `sol: 0` and the devnet RPC airdrop
 * is closed (410), so burners hold mUSDC but cannot pay fees / ATA rent.
 *
 * Policy (all enforced server-side):
 *   - exactly GAS_GRANT_LAMPORTS (0.005 SOL) per pubkey, ONCE per pubkey (persisted, git-ignored)
 *   - per-IP rate limit (in-memory, sliding window) + global hourly cap
 *   - recipient must be a valid on-curve ed25519 pubkey (a real wallet, not a PDA),
 *     not the authority itself, and an empty system account (burner-like)
 *   - authority keeps a reserve floor so it can still settle markets
 *   - the grant is reserved BEFORE sending, so concurrent requests can't double-pay
 * No IP addresses are persisted.
 */
import "server-only";

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { LAMPORTS_PER_SOL, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from "@solana/web3.js";
import { z } from "zod";

import { getAuthorityKeypair } from "@/config/security";
import { assertDevnetConnection, createDevnetContext } from "@/lib/predict/client";

export const GAS_GRANT_LAMPORTS = 5_000_000; // 0.005 SOL
const AUTHORITY_RESERVE_LAMPORTS = 50_000_000; // keep ≥ 0.05 SOL for settlements
const MAX_RECIPIENT_LAMPORTS = GAS_GRANT_LAMPORTS; // already has gas → no grant
const IP_WINDOW_MS = 10 * 60_000;
const IP_MAX_IN_WINDOW = 3;
const GLOBAL_MAX_PER_HOUR = 60;

const GrantSchema = z
  .object({
    pubkey: z.string(),
    lamports: z.number().int(),
    status: z.enum(["reserved", "confirmed", "failed"]),
    signature: z.string().nullable(),
    at: z.string(),
  })
  .strict();
const StoreSchema = z.object({ version: z.literal(1), grants: z.record(z.string(), GrantSchema) }).strict();
type Store = z.infer<typeof StoreSchema>;
type Grant = z.infer<typeof GrantSchema>;

function load(): Store {
  if (!existsSync(path.join(process.cwd(), "data", "oraclex-gas-grants.json"))) return { version: 1, grants: {} };
  return StoreSchema.parse(JSON.parse(readFileSync(path.join(process.cwd(), "data", "oraclex-gas-grants.json"), "utf8")));
}
function save(store: Store) {
  const file = path.join(process.cwd(), "data", "oraclex-gas-grants.json");
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(StoreSchema.parse(store), null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}
function putGrant(g: Grant) {
  const s = load();
  s.grants[g.pubkey] = g;
  save(s);
}

// ── rate limiting (in-memory; per server instance) ──
const ipHits = new Map<string, number[]>();
const globalHits: number[] = [];
function rateLimited(ip: string, now = Date.now()): string | null {
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  if (hits.length >= IP_MAX_IN_WINDOW) return "rate_limited_ip";
  while (globalHits.length && now - globalHits[0] > 3_600_000) globalHits.shift();
  if (globalHits.length >= GLOBAL_MAX_PER_HOUR) return "rate_limited_global";
  hits.push(now);
  ipHits.set(ip, hits);
  globalHits.push(now);
  return null;
}

const inFlight = new Set<string>();

export type GasResult =
  | { ok: true; pubkey: string; lamports: number; signature: string; explorer: string }
  | { ok: false; status: number; error: string; detail?: string; signature?: string | null };

export const GasRequestSchema = z.object({ pubkey: z.string().trim().min(32).max(44) }).strict();

export async function grantGas(rawPubkey: string, clientIp: string): Promise<GasResult> {
  let recipient: PublicKey;
  try {
    recipient = new PublicKey(rawPubkey);
    if (recipient.toBase58() !== rawPubkey) throw new Error("non-canonical");
  } catch {
    return { ok: false, status: 400, error: "invalid_pubkey" };
  }
  if (!PublicKey.isOnCurve(recipient.toBytes())) return { ok: false, status: 400, error: "pubkey_not_on_curve", detail: "PDAs / program addresses are not burner wallets" };

  const key = recipient.toBase58();
  const prior = load().grants[key];
  if (prior && prior.status !== "failed") {
    return { ok: false, status: 409, error: "already_granted", signature: prior.signature };
  }
  if (inFlight.has(key)) return { ok: false, status: 409, error: "grant_in_progress" };

  const limited = rateLimited(clientIp);
  if (limited) return { ok: false, status: 429, error: limited };

  const authority = getAuthorityKeypair();
  if (recipient.equals(authority.publicKey)) return { ok: false, status: 400, error: "recipient_is_authority" };

  inFlight.add(key);
  try {
    const ctx = createDevnetContext();
    await assertDevnetConnection(ctx.connection);
    const [recipientInfo, authorityLamports] = await Promise.all([
      ctx.connection.getAccountInfo(recipient, "confirmed"),
      ctx.connection.getBalance(authority.publicKey, "confirmed"),
    ]);
    if (recipientInfo && (!recipientInfo.owner.equals(SystemProgram.programId) || recipientInfo.data.length > 0)) {
      return { ok: false, status: 400, error: "recipient_not_wallet", detail: "recipient is not an empty system account" };
    }
    if ((recipientInfo?.lamports ?? 0) >= MAX_RECIPIENT_LAMPORTS) {
      return { ok: false, status: 409, error: "recipient_already_has_gas" };
    }
    if (authorityLamports - GAS_GRANT_LAMPORTS < AUTHORITY_RESERVE_LAMPORTS) {
      return { ok: false, status: 503, error: "faucet_depleted", detail: `authority below reserve (${authorityLamports / LAMPORTS_PER_SOL} SOL)` };
    }

    putGrant({ pubkey: key, lamports: GAS_GRANT_LAMPORTS, status: "reserved", signature: null, at: new Date().toISOString() });
    try {
      const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: recipient, lamports: GAS_GRANT_LAMPORTS }));
      const signature = await sendAndConfirmTransaction(ctx.connection, tx, [authority], { commitment: "confirmed" });
      putGrant({ pubkey: key, lamports: GAS_GRANT_LAMPORTS, status: "confirmed", signature, at: new Date().toISOString() });
      return { ok: true, pubkey: key, lamports: GAS_GRANT_LAMPORTS, signature, explorer: `https://solscan.io/tx/${signature}?cluster=devnet` };
    } catch (e) {
      putGrant({ pubkey: key, lamports: GAS_GRANT_LAMPORTS, status: "failed", signature: null, at: new Date().toISOString() });
      return { ok: false, status: 502, error: "transfer_failed", detail: (e instanceof Error ? e.message : String(e)).split("\n")[0] };
    }
  } finally {
    inFlight.delete(key);
  }
}
