"use client";

import "@/lib/client/polyfills";

import type { MarketAccount } from "@pm-amm/sdk";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState } from "react";

import { TxStatus } from "@/components/tx-status";
import { Notice } from "@/components/ui";
import { Btn, WalletFunding } from "@/components/wallet-funding";
import { micro, pct } from "@/lib/client/format";
import type { MarketJson } from "@/lib/client/types";
import { useTxFlow } from "@/lib/client/tx-flow";
import { useBurner } from "@/lib/client/wallet-provider";
import { createReadOnlyPredictClient } from "@/lib/predict/client";
import { DEFAULT_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS, parseHumanUsdc, quoteBuy, type TypedSwapQuote } from "@/lib/predict/quotes";

const SLIPPAGES = [50, 100, 200, 500];
/** Fees + up to two outcome-ATA rents (~0.00204 SOL each). */
const MIN_LAMPORTS_TO_TRADE = 2_500_000n;

export function TradePanel({ market, onTraded }: { market: MarketJson; onTraded?: () => void }) {
  const { publicKey, balances, devnet, getClient, refreshBalances } = useBurner();
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [amount, setAmount] = useState("10");
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [account, setAccount] = useState<MarketAccount | null>(null);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TypedSwapQuote | null>(null);
  const tx = useTxFlow();
  const pda = useMemo(() => new PublicKey(market.marketPda), [market.marketPda]);

  const fetchAccount = useCallback(async (): Promise<{ m: MarketAccount } | { err: string }> => {
    try {
      const m = await createReadOnlyPredictClient(devnet()).fetchMarket(pda);
      return m ? { m } : { err: "market account not found on devnet" };
    } catch (e) {
      return { err: e instanceof Error ? e.message.split("\n")[0] : String(e) };
    }
  }, [devnet, pda]);

  const applyAccount = useCallback((r: { m: MarketAccount } | { err: string }) => {
    if ("m" in r) {
      setAccount(r.m);
      setAccountErr(null);
      return r.m;
    }
    setAccountErr(r.err);
    return null;
  }, []);

  const loadAccount = useCallback(async () => applyAccount(await fetchAccount()), [fetchAccount, applyAccount]);

  useEffect(() => {
    const run = () => void fetchAccount().then(applyAccount);
    run();
    const t = setInterval(() => document.visibilityState === "visible" && run(), 12_000);
    return () => clearInterval(t);
  }, [fetchAccount, applyAccount]);

  const parsed = useMemo(() => {
    try {
      const v = parseHumanUsdc(amount.trim());
      return v > 0n ? { ok: true as const, v } : { ok: false as const, err: "Enter an amount above 0" };
    } catch (e) {
      return { ok: false as const, err: e instanceof Error ? e.message : "Invalid amount" };
    }
  }, [amount]);

  const q = useMemo(() => {
    if (!account || !parsed.ok) return null;
    try {
      return { ok: true as const, q: quoteBuy(account, side, parsed.v, slippageBps) };
    } catch (e) {
      return { ok: false as const, err: e instanceof Error ? e.message : String(e) };
    }
  }, [account, parsed, side, slippageBps]);

  const tradingOpen = market.status === "trading";
  const insufficientUsdc = parsed.ok && balances !== null && balances.usdcMicro < parsed.v;
  const lowSol = balances !== null && balances.lamports < MIN_LAMPORTS_TO_TRADE;
  const canReview = tradingOpen && publicKey && q?.ok && !insufficientUsdc && !lowSol && !tx.busy;

  const execute = async () => {
    // Re-quote against fresh on-chain state immediately before signing.
    const fresh = await loadAccount();
    if (!fresh || !parsed.ok) return;
    let final: TypedSwapQuote;
    try {
      final = quoteBuy(fresh, side, parsed.v, slippageBps);
    } catch (e) {
      setConfirming(null);
      tx.reset();
      setAccountErr(e instanceof Error ? e.message : String(e));
      return;
    }
    setConfirming(null);
    await tx.run(
      async () => {
        const client = await getClient();
        return client.send.swap(pda, final.direction, Number(final.amountIn), Number(final.minOut));
      },
      () => {
        void refreshBalances();
        void loadAccount();
        onTraded?.();
      },
    );
  };

  if (!tradingOpen) {
    return (
      <div className="space-y-3">
        <Notice tone={market.status === "resolved" ? "ok" : "warn"}>
          {market.status === "resolved"
            ? `Trading closed — resolved ${market.winner?.toUpperCase() ?? ""}. Winning tokens redeem 1:1 for mUSDC on the Portfolio page.`
            : market.status === "missing"
              ? "Market account not found on devnet."
              : "Trading closed at the target time. Awaiting oracle evidence and settlement."}
        </Notice>
        <WalletFunding compact />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <WalletFunding compact />
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Outcome">
        {(["yes", "no"] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={side === s}
            onClick={() => setSide(s)}
            className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
              side === s ? (s === "yes" ? "border-ok bg-ok/15" : "border-no bg-no/15") : "border-line bg-ink-850 hover:border-line-strong"
            }`}
          >
            <span className={`block text-xs font-semibold ${s === "yes" ? "text-ok" : "text-no"}`}>BUY {s.toUpperCase()}</span>
            <span className="num text-lg">{pct(market.probabilities?.[s])}</span>
          </button>
        ))}
      </div>
      <label className="block space-y-1">
        <span className="flex justify-between text-xs text-muted">
          <span>Amount (mUSDC)</span>
          {balances && (
            <button type="button" className="num text-electric hover:underline" onClick={() => setAmount(micro(balances.usdcMicro, 6).replace(/,/g, ""))}>
              max {micro(balances.usdcMicro)}
            </button>
          )}
        </span>
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          className="num w-full rounded-md border border-line bg-ink-850 px-3 py-2 text-lg focus:border-electric/60 focus:outline-none"
        />
      </label>
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted">Max slippage</span>
        <div className="flex gap-1">
          {SLIPPAGES.filter((s) => s <= MAX_SLIPPAGE_BPS).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSlippageBps(s)}
              className={`num rounded border px-2 py-0.5 ${slippageBps === s ? "border-electric text-electric" : "border-line text-muted hover:text-fg"}`}
            >
              {s / 100}%
            </button>
          ))}
        </div>
      </div>

      <QuoteBox parsedErr={parsed.ok ? null : parsed.err} q={q} accountErr={accountErr} loading={!account && !accountErr} />

      {insufficientUsdc && <Notice tone="warn">Not enough mUSDC. Use “Get test mUSDC”.</Notice>}
      {lowSol && <Notice tone="warn">Need ≥ 0.0025 SOL for fees and token-account rent. Use “Get 0.005 SOL fees”.</Notice>}

      {confirming ? (
        <div className="space-y-2 rounded-md border border-accent/40 bg-accent/5 p-3 text-sm">
          <p>
            Swap <span className="num">{micro(confirming.amountIn, 6)}</span> mUSDC for at least{" "}
            <span className="num">{micro(confirming.minOut, 6)}</span> {side.toUpperCase()}? The quote is refreshed against on-chain state before signing; the program
            rejects the swap if output falls below the minimum.
          </p>
          <div className="flex gap-2">
            <Btn variant="primary" onClick={() => void execute()} disabled={tx.busy}>
              Confirm &amp; sign
            </Btn>
            <Btn onClick={() => setConfirming(null)}>Cancel</Btn>
          </div>
        </div>
      ) : (
        <Btn
          variant={side}
          className="w-full py-2.5 text-sm"
          disabled={!canReview}
          onClick={() => {
            tx.reset();
            if (q?.ok) setConfirming(q.q);
          }}
        >
          {tx.busy ? "Working…" : `Review buy ${side.toUpperCase()}`}
        </Btn>
      )}
      <TxStatus state={tx.state} />
    </div>
  );
}

function QuoteBox({
  q,
  parsedErr,
  accountErr,
  loading,
}: {
  q: { ok: true; q: TypedSwapQuote } | { ok: false; err: string } | null;
  parsedErr: string | null;
  accountErr: string | null;
  loading: boolean;
}) {
  if (accountErr) return <Notice tone="bad">Quote unavailable: {accountErr}</Notice>;
  if (parsedErr) return <p className="text-xs text-bad">{parsedErr}</p>;
  if (loading || !q) return <div className="h-28 animate-pulse rounded-md bg-ink-850" />;
  if (!q.ok) return <Notice tone="bad">Quote failed: {q.err}</Notice>;
  const x = q.q;
  const rows: [string, string][] = [
    ["Fee (2% of USDC leg, on input)", `${micro(x.feeMicroUsdc, 6)} mUSDC`],
    ["Into curve", `${micro(x.curveInput, 6)} mUSDC`],
    ["Expected out", `${micro(x.expectedOut, 6)} ${x.direction === "usdcToYes" ? "YES" : "NO"}`],
    [`Minimum out (${x.slippageBps / 100}% slippage)`, `${micro(x.minOut, 6)}`],
    ["Avg. price / share (incl. fee)", x.effectivePricePerShare !== null ? `${x.effectivePricePerShare.toFixed(4)} mUSDC` : "—"],
    ["P(YES) before", pct(x.priceYesBefore, 2)],
  ];
  return (
    <dl className="space-y-1 rounded-md border border-line bg-ink-850 p-3 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3">
          <dt className="text-muted">{k}</dt>
          <dd className="num">{v}</dd>
        </div>
      ))}
      <p className="pt-1 text-[10px] text-faint">Exact SDK quote (quoteSwap + minOutput) against the live market account. Winning shares pay 1 mUSDC each.</p>
    </dl>
  );
}
