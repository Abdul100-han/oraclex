/**
 * Portfolio reads for a wallet (burner or any devnet wallet) — real on-chain state only.
 *
 * One getMultipleAccountsInfo call for: wallet, mUSDC ATA, YES/NO ATAs of every
 * ORACLEX market (registry), plus the batched market/vault read. Activity is the
 * wallet's real signature list from devnet RPC. No PnL / entry prices are derived
 * (we do not have cost-basis data that would make them truthful).
 */
import "server-only";

import bs58 from "bs58";

import { getAssociatedTokenAddressSync, unpackAccount } from "@solana/spl-token";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

import { DEVNET_USDC_MINT } from "@/config/network";
import { createDevnetContext, createReadOnlyPredictClient } from "@/lib/predict/client";
import { buildMarketView, fetchLiveMarkets, loadRegistry } from "@/lib/predict/markets";

let ctx: ReturnType<typeof createDevnetContext> | null = null;
const getCtx = () => (ctx ??= createDevnetContext());

export function parseWallet(raw: string): PublicKey | null {
  try {
    const pk = new PublicKey(raw);
    return pk.toBase58() === raw ? pk : null;
  } catch {
    return null;
  }
}

export async function getPortfolio(owner: PublicKey) {
  const c = getCtx();
  const registry = loadRegistry();
  const usdcMint = new PublicKey(DEVNET_USDC_MINT);
  const markets = registry.markets;
  const keys = [
    owner,
    getAssociatedTokenAddressSync(usdcMint, owner),
    ...markets.flatMap((m) => [getAssociatedTokenAddressSync(new PublicKey(m.yesMint), owner), getAssociatedTokenAddressSync(new PublicKey(m.noMint), owner)]),
  ];
  const client = createReadOnlyPredictClient(c);
  const [{ context, value }, live, sigs] = await Promise.all([
    c.connection.getMultipleAccountsInfoAndContext(keys, "confirmed"),
    markets.length ? fetchLiveMarkets(client, markets) : Promise.resolve([]),
    c.connection.getSignaturesForAddress(owner, { limit: 25 }, "confirmed"),
  ]);
  const amount = (i: number): bigint => {
    const info = value[i];
    if (!info) return 0n;
    try {
      return unpackAccount(keys[i], info, info.owner).amount;
    } catch {
      return 0n;
    }
  };
  const lamports = value[0]?.lamports ?? 0;
  const now = Math.floor(Date.now() / 1000);
  const positions = markets
    .map((m, i) => {
      const yes = amount(2 + 2 * i);
      const no = amount(3 + 2 * i);
      const view = buildMarketView(m, live[i], now);
      const winner = view.winner;
      const claimableMicro = view.status === "resolved" ? (winner === "yes" ? yes : winner === "no" ? no : 0n) : 0n;
      const redeemablePairsMicro = view.status === "trading" ? (yes < no ? yes : no) : 0n;
      return {
        marketId: m.id,
        marketPda: m.marketPda,
        question: m.rules.question,
        asset: m.rules.asset,
        status: view.status,
        winner,
        probabilities: view.probabilities,
        yesMicro: yes.toString(),
        noMicro: no.toString(),
        /** 1 winning token → 1 mUSDC via claimWinnings. */
        claimableMicroUsdc: claimableMicro.toString(),
        /** min(YES, NO) while trading → redeemPair returns 1 mUSDC per pair. */
        redeemablePairsMicro: redeemablePairsMicro.toString(),
        /** Mark-to-model value of holdings at the current implied probability (display only, not PnL). */
        markValueMicroUsdc:
          view.probabilities && view.status === "trading"
            ? Math.round(Number(yes) * view.probabilities.yes + Number(no) * view.probabilities.no).toString()
            : claimableMicro.toString(),
      };
    })
    .filter((p) => p.yesMicro !== "0" || p.noMicro !== "0");
  return {
    wallet: owner.toBase58(),
    slot: context.slot,
    sol: { lamports, sol: lamports / LAMPORTS_PER_SOL },
    usdc: { mint: DEVNET_USDC_MINT, micro: amount(1).toString() },
    positions,
    activity: sigs.map((s) => ({
      signature: s.signature,
      slot: s.slot,
      blockTime: s.blockTime ?? null,
      status: s.err ? "failed" : (s.confirmationStatus ?? "confirmed"),
      err: s.err ? JSON.stringify(s.err) : null,
      explorer: `https://solscan.io/tx/${s.signature}?cluster=devnet`,
    })),
    fetchedAt: new Date().toISOString(),
  };
}

const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
/** Base58 that decodes to exactly 64 bytes (an ed25519 signature). */
export function isSignature(s: string): boolean {
  if (!SIG_RE.test(s)) return false;
  try {
    return bs58.decode(s).length === 64;
  } catch {
    return false;
  }
}

export async function getTransactionStatus(signature: string) {
  const c = getCtx();
  const { context, value } = await c.connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
  const st = value[0];
  if (!st) return { signature, found: false as const, slot: context.slot };
  let blockTime: number | null = null;
  try {
    blockTime = await c.connection.getBlockTime(st.slot);
  } catch {
    blockTime = null;
  }
  return {
    signature,
    found: true as const,
    confirmationStatus: st.confirmationStatus ?? null,
    confirmed: !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized"),
    err: st.err ? JSON.stringify(st.err) : null,
    slot: st.slot,
    confirmations: st.confirmations,
    blockTime,
    explorer: `https://solscan.io/tx/${signature}?cluster=devnet`,
    checkedAtSlot: context.slot,
  };
}
