"use client";

import "@/lib/client/polyfills";

import type { PmAmmClient } from "@pm-amm/sdk";
import type { Keypair } from "@solana/web3.js";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { createDevnetContext, createSigningPredictClient, type DevnetContext } from "@/lib/predict/client";
import { exportBurnerSecret, getBurnerBalances, loadOrCreateBurner, requestFaucet, resetBurner } from "@/lib/wallet/burner";

/**
 * Devnet burner wallet context.
 *
 * SECURITY: the secret key stays in this browser's localStorage. It is only
 * used to sign locally; the only things sent off-device are the PUBLIC key
 * (PREDICT faucet, /api/faucet/gas, /api/portfolio) and signed transactions
 * (devnet RPC).
 */

export type Balances = { lamports: bigint; sol: number; usdcMicro: bigint; slot: number };

export type ActionResult = { ok: true; signature: string | null; message: string } | { ok: false; message: string };

type WalletState = {
  ready: boolean;
  publicKey: string | null;
  balances: Balances | null;
  balanceError: string | null;
  refreshBalances: () => Promise<void>;
  requestMusdc: () => Promise<ActionResult>;
  requestGas: () => Promise<ActionResult>;
  getClient: () => Promise<PmAmmClient>;
  devnet: () => DevnetContext;
  exportSecret: () => string | null;
  reset: () => void;
};

const Ctx = createContext<WalletState | null>(null);

// ── burner key as an external store (localStorage), null on the server ──
type KeyStore = { kp: Keypair | null; error: string | null };
let keyStore: KeyStore | null = null;
const keyListeners = new Set<() => void>();
function readKeyStore(): KeyStore {
  if (!keyStore) {
    try {
      keyStore = { kp: loadOrCreateBurner(), error: null };
    } catch (e) {
      keyStore = { kp: null, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return keyStore;
}
const SERVER_KEY: KeyStore = { kp: null, error: null };
function subscribeKey(cb: () => void) {
  keyListeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith("oraclex:")) {
      keyStore = null; // another tab reset/imported the burner
      cb();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    keyListeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}
function resetKeyStore() {
  resetBurner();
  keyStore = null;
  keyListeners.forEach((l) => l());
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { kp, error: keyError } = useSyncExternalStore(subscribeKey, readKeyStore, () => SERVER_KEY);
  const [balanceState, setBalanceState] = useState<{ pk: string; balances: Balances | null; error: string | null } | null>(null);
  const ctxRef = useRef<DevnetContext | null>(null);
  const clientRef = useRef<{ pk: string; client: Promise<PmAmmClient> } | null>(null);

  const devnet = useCallback(() => {
    ctxRef.current ??= createDevnetContext(); // throws DevnetOnlyError on any non-devnet config
    return ctxRef.current;
  }, []);

  const pk58 = kp?.publicKey.toBase58() ?? null;
  const balances = balanceState && balanceState.pk === pk58 ? balanceState.balances : null;
  const balanceError = keyError ?? (balanceState && balanceState.pk === pk58 ? balanceState.error : null);

  const readBalances = useCallback(async () => {
    if (!kp) return null;
    const pk = kp.publicKey.toBase58();
    try {
      const b = await getBurnerBalances(devnet().connection, kp.publicKey);
      return { pk, balances: { lamports: b.lamports, sol: b.sol, usdcMicro: b.usdcMicro, slot: b.slot }, error: null };
    } catch (e) {
      return { pk, balances: null, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
    }
  }, [kp, devnet]);

  const applyBalances = useCallback((r: { pk: string; balances: Balances | null; error: string | null } | null) => {
    if (!r) return;
    // keep last good balances on a transient read error
    setBalanceState((prev) => ({ pk: r.pk, balances: r.balances ?? (prev?.pk === r.pk ? prev.balances : null), error: r.error }));
  }, []);

  const refreshBalances = useCallback(async () => applyBalances(await readBalances()), [readBalances, applyBalances]);

  useEffect(() => {
    if (!kp) return;
    const run = () => void readBalances().then(applyBalances);
    run();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") run();
    }, 20_000);
    return () => clearInterval(t);
  }, [kp, readBalances, applyBalances]);

  const requestMusdc = useCallback(async (): Promise<ActionResult> => {
    if (!kp) return { ok: false, message: "wallet not ready" };
    const r = await requestFaucet(devnet().connection, kp.publicKey, "player");
    await refreshBalances();
    if (!r.ok) {
      const retry = r.retryAfterSecs ? ` — retry in ${r.retryAfterSecs}s` : "";
      return { ok: false, message: `${r.reason}${retry}` };
    }
    return { ok: true, signature: r.signature, message: `Received ${r.usdc} mUSDC${r.sol ? ` + ${r.sol} SOL` : ""}` };
  }, [kp, devnet, refreshBalances]);

  const requestGas = useCallback(async (): Promise<ActionResult> => {
    if (!kp) return { ok: false, message: "wallet not ready" };
    try {
      const res = await fetch("/api/faucet/gas", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pubkey: kp.publicKey.toBase58() }), // public key ONLY
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; signature?: string; error?: string; detail?: string; sol?: number };
      await refreshBalances();
      if (!res.ok || !body.ok) return { ok: false, message: body.detail ?? body.error ?? `HTTP ${res.status}` };
      return { ok: true, signature: body.signature ?? null, message: `Received ${body.sol ?? 0.005} SOL fee stipend` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }, [kp, refreshBalances]);

  const getClient = useCallback(async () => {
    if (!kp) throw new Error("wallet not ready");
    const pk = kp.publicKey.toBase58();
    if (!clientRef.current || clientRef.current.pk !== pk) {
      const client = createSigningPredictClient(kp, devnet()); // awaits devnet genesis check
      client.catch(() => {
        clientRef.current = null;
      });
      clientRef.current = { pk, client };
    }
    return clientRef.current.client;
  }, [kp, devnet]);

  const reset = useCallback(() => {
    clientRef.current = null;
    resetKeyStore(); // a fresh burner is generated on next read
  }, []);

  const value = useMemo<WalletState>(
    () => ({
      ready: kp !== null,
      publicKey: pk58,
      balances,
      balanceError,
      refreshBalances,
      requestMusdc,
      requestGas,
      getClient,
      devnet,
      exportSecret: () => exportBurnerSecret(),
      reset,
    }),
    [kp, pk58, balances, balanceError, refreshBalances, requestMusdc, requestGas, getClient, devnet, reset],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBurner(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBurner must be used inside <WalletProvider>");
  return v;
}

/**
 * Wait until the devnet RPC reports the signature as confirmed/finalized,
 * via our server's /api/transactions route (independent RPC check).
 * Resolves with the final status; never claims success on timeout.
 */
export async function waitForConfirmation(
  signature: string,
  { timeoutMs = 75_000, intervalMs = 2_000 } = {},
): Promise<{ state: "confirmed" | "failed" | "timeout"; slot: number | null; err: string | null; confirmationStatus: string | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`/api/transactions/${signature}`, { cache: "no-store" });
      if (res.ok) {
        const s = (await res.json()) as { found: boolean; confirmed?: boolean; err?: string | null; slot?: number; confirmationStatus?: string | null };
        if (s.found && s.err) return { state: "failed", slot: s.slot ?? null, err: s.err, confirmationStatus: s.confirmationStatus ?? null };
        if (s.found && s.confirmed) return { state: "confirmed", slot: s.slot ?? null, err: null, confirmationStatus: s.confirmationStatus ?? null };
      }
    } catch {
      /* transient — keep polling */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { state: "timeout", slot: null, err: null, confirmationStatus: null };
}
