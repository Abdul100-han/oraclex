"use client";

import { Coins, Fuel, RefreshCw } from "lucide-react";
import { useState } from "react";

import { ExtLink } from "@/components/ui";
import { micro, shortAddr, solscanAccount, solscanTx } from "@/lib/client/format";
import { type ActionResult, useBurner } from "@/lib/client/wallet-provider";

/** Burner address, SOL + mUSDC balances, PREDICT mUSDC faucet and ORACLEX gas stipend. */
export function WalletFunding({ compact = false }: { compact?: boolean }) {
  const { publicKey, balances, balanceError, requestMusdc, requestGas, refreshBalances } = useBurner();
  const [busy, setBusy] = useState<null | "usdc" | "gas" | "refresh">(null);
  const [result, setResult] = useState<ActionResult | null>(null);

  const act = async (kind: "usdc" | "gas", fn: () => Promise<ActionResult>) => {
    setBusy(kind);
    setResult(null);
    try {
      setResult(await fn());
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted">Burner wallet</span>
        {publicKey ? (
          <ExtLink href={solscanAccount(publicKey)} className="num text-xs">
            {shortAddr(publicKey, compact ? 4 : 6)}
          </ExtLink>
        ) : (
          <span className="text-faint">creating…</span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Bal label="mUSDC" value={balances ? micro(balances.usdcMicro) : "—"} />
        <Bal label="SOL" value={balances ? balances.sol.toFixed(4) : "—"} />
      </div>
      {balanceError && <p className="text-xs text-bad">Balance read failed: {balanceError}</p>}
      <div className="flex flex-wrap gap-2">
        <Btn onClick={() => act("usdc", requestMusdc)} disabled={!publicKey || busy !== null} icon={<Coins className="size-3.5" />}>
          {busy === "usdc" ? "Requesting…" : "Get test mUSDC"}
        </Btn>
        <Btn onClick={() => act("gas", requestGas)} disabled={!publicKey || busy !== null} icon={<Fuel className="size-3.5" />}>
          {busy === "gas" ? "Sending…" : "Get 0.005 SOL fees"}
        </Btn>
        <Btn
          onClick={async () => {
            setBusy("refresh");
            await refreshBalances();
            setBusy(null);
          }}
          disabled={!publicKey || busy !== null}
          icon={<RefreshCw className={`size-3.5 ${busy === "refresh" ? "animate-spin" : ""}`} />}
          aria-label="Refresh balances"
        />
      </div>
      {result && (
        <p className={`text-xs ${result.ok ? "text-ok" : "text-bad"}`}>
          {result.message}
          {result.ok && result.signature && (
            <>
              {" "}
              <ExtLink href={solscanTx(result.signature)} className="num">
                {shortAddr(result.signature, 6)}
              </ExtLink>
            </>
          )}
        </p>
      )}
      {!compact && (
        <p className="text-[11px] leading-relaxed text-faint">
          The key lives only in this browser&apos;s localStorage. Faucets receive your public key only. mUSDC comes from the PREDICT devnet faucet; the
          one-time SOL fee stipend comes from the ORACLEX builder wallet.
        </p>
      )}
    </div>
  );
}

function Bal({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line bg-ink-850 px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-faint">{label}</p>
      <p className="num text-base">{value}</p>
    </div>
  );
}

export function Btn({
  children,
  icon,
  variant = "ghost",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode; variant?: "ghost" | "primary" | "yes" | "no" | "danger" }) {
  const v = {
    ghost: "border-line bg-ink-850 text-fg hover:border-line-strong",
    primary: "border-accent bg-accent text-white hover:bg-accent/90",
    yes: "border-ok/60 bg-ok/15 text-ok hover:bg-ok/25",
    no: "border-no/60 bg-no/15 text-no hover:bg-no/25",
    danger: "border-bad/50 bg-bad/10 text-bad hover:bg-bad/20",
  }[variant];
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${v} ${rest.className ?? ""}`}
    >
      {icon}
      {children}
    </button>
  );
}
