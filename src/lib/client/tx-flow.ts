"use client";

import "@/lib/client/polyfills";

import { mapAnchorError } from "@pm-amm/sdk";
import { useCallback, useState } from "react";

import { waitForConfirmation } from "@/lib/client/wallet-provider";

export type TxPhase =
  | { phase: "idle" }
  | { phase: "signing" }
  | { phase: "submitted"; signature: string }
  | { phase: "confirmed"; signature: string; slot: number | null; confirmationStatus: string | null }
  | { phase: "failed"; signature: string | null; message: string }
  | { phase: "unknown"; signature: string; message: string };

/** Human message for a thrown SDK/Anchor/RPC error. */
export function describeError(e: unknown): string {
  const mapped = mapAnchorError(e);
  if (mapped) return `${mapped.name}${mapped.msg ? `: ${mapped.msg}` : ""} (program error ${mapped.code})`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/insufficient lamports|insufficient funds for rent|0x1\b/i.test(msg)) return "Insufficient devnet SOL for fees/rent — request the SOL fee stipend.";
  if (/blockhash not found|block height exceeded/i.test(msg)) return "Transaction expired before landing (devnet congestion). Nothing was charged; try again.";
  if (/429|Too Many Requests/i.test(msg)) return "Devnet RPC rate-limited the request (429). Wait a few seconds and retry.";
  return msg.split("\n")[0].slice(0, 300);
}

/** Extract a signature from a web3.js SendTransactionError / confirm-timeout if present. */
function signatureFrom(e: unknown): string | null {
  const m = (e instanceof Error ? e.message : String(e)).match(/[1-9A-HJ-NP-Za-km-z]{80,90}/);
  return m ? m[0] : null;
}

/**
 * Sign + send via the SDK, then INDEPENDENTLY wait for the devnet RPC to report
 * confirmed/finalized. "confirmed" is only set from that RPC answer.
 */
export function useTxFlow() {
  const [state, setState] = useState<TxPhase>({ phase: "idle" });

  const run = useCallback(async (send: () => Promise<string>, onDone?: () => void) => {
    setState({ phase: "signing" });
    let signature: string;
    try {
      signature = await send();
    } catch (e) {
      const sig = signatureFrom(e);
      if (sig) {
        // Sent but the SDK's own confirm failed/timed out — let the RPC decide.
        setState({ phase: "submitted", signature: sig });
        const r = await waitForConfirmation(sig);
        if (r.state === "confirmed") setState({ phase: "confirmed", signature: sig, slot: r.slot, confirmationStatus: r.confirmationStatus });
        else if (r.state === "failed") setState({ phase: "failed", signature: sig, message: `${describeError(e)} — on-chain error ${r.err}` });
        else setState({ phase: "unknown", signature: sig, message: describeError(e) });
      } else {
        setState({ phase: "failed", signature: null, message: describeError(e) });
      }
      onDone?.();
      return;
    }
    setState({ phase: "submitted", signature });
    const r = await waitForConfirmation(signature);
    if (r.state === "confirmed") setState({ phase: "confirmed", signature, slot: r.slot, confirmationStatus: r.confirmationStatus });
    else if (r.state === "failed") setState({ phase: "failed", signature, message: `Transaction failed on-chain: ${r.err}` });
    else setState({ phase: "unknown", signature, message: "RPC has not confirmed this signature yet. Check Solscan before retrying." });
    onDone?.();
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);
  return { state, run, reset, busy: state.phase === "signing" || state.phase === "submitted" };
}
