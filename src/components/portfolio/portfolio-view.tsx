"use client";

import "@/lib/client/polyfills";

import { PublicKey } from "@solana/web3.js";
import Link from "next/link";
import { useState } from "react";

import { TxStatus } from "@/components/tx-status";
import { Badge, Card, ExtLink, Notice, Skeleton, StatusBadge } from "@/components/ui";
import { Btn, WalletFunding } from "@/components/wallet-funding";
import { micro, pct, relative, shortAddr, utc } from "@/lib/client/format";
import type { PortfolioResponse } from "@/lib/client/types";
import { useTxFlow } from "@/lib/client/tx-flow";
import { useNow, usePoll } from "@/lib/client/use-poll";
import { useBurner } from "@/lib/client/wallet-provider";

type Position = PortfolioResponse["positions"][number];
type Pending = { kind: "claim" | "redeem"; p: Position } | null;

export function PortfolioView() {
  const wallet = useBurner();
  const { data, error, loading, refresh } = usePoll<PortfolioResponse>(wallet.publicKey ? `/api/portfolio/${wallet.publicKey}` : null, 30_000);
  const [pending, setPending] = useState<Pending>(null);
  const tx = useTxFlow();
  const now = useNow();

  const execute = async () => {
    if (!pending) return;
    const { kind, p } = pending;
    setPending(null);
    await tx.run(
      async () => {
        const client = await wallet.getClient();
        const pda = new PublicKey(p.marketPda);
        return kind === "claim" ? client.send.claimWinnings(pda) : client.send.redeemPair(pda, Number(p.redeemablePairsMicro));
      },
      () => {
        void refresh();
        void wallet.refreshBalances();
      },
    );
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
      <div className="space-y-4">
        <Card title="Wallet">
          <WalletFunding />
        </Card>
        <KeyManagement />
      </div>
      <div className="space-y-4">
        {error && <Notice tone="bad">Portfolio read failed: {error}</Notice>}
        <Card title="Positions" right={data ? <span className="num text-[11px] text-faint">slot {data.slot}</span> : null}>
          {!wallet.publicKey || (loading && !data) ? (
            <Skeleton className="h-28" />
          ) : !data || data.positions.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">
              No YES/NO tokens in ORACLEX markets yet.{" "}
              <Link href="/markets" className="text-electric hover:underline">
                Find a market →
              </Link>
            </p>
          ) : (
            <div className="space-y-3">
              {data.positions.map((p) => (
                <PositionRow key={p.marketId} p={p} busy={tx.busy} onAction={(kind) => (tx.reset(), setPending({ kind, p }))} />
              ))}
            </div>
          )}
          {pending && (
            <div className="mt-3 space-y-2 rounded-md border border-accent/40 bg-accent/5 p-3 text-sm">
              <p>
                {pending.kind === "claim" ? (
                  <>
                    Claim winnings on market <span className="num">#{pending.p.marketId}</span>: burn{" "}
                    <span className="num">{micro(pending.p.claimableMicroUsdc, 6)}</span> {pending.p.winner?.toUpperCase()} tokens for{" "}
                    <span className="num">{micro(pending.p.claimableMicroUsdc, 6)}</span> mUSDC?
                  </>
                ) : (
                  <>
                    Redeem <span className="num">{micro(pending.p.redeemablePairsMicro, 6)}</span> YES+NO pairs on market{" "}
                    <span className="num">#{pending.p.marketId}</span> for <span className="num">{micro(pending.p.redeemablePairsMicro, 6)}</span> mUSDC?
                  </>
                )}
              </p>
              <div className="flex gap-2">
                <Btn variant="primary" onClick={() => void execute()}>
                  Confirm &amp; sign
                </Btn>
                <Btn onClick={() => setPending(null)}>Cancel</Btn>
              </div>
            </div>
          )}
          <div className="mt-3">
            <TxStatus state={tx.state} />
          </div>
          <p className="mt-3 text-[10px] text-faint">
            Holdings are read from devnet token accounts. “Mark value” = holdings × current pool probability (model value, not a sale price). ORACLEX does not
            show PnL or average entry prices because it does not track your cost basis.
          </p>
        </Card>
        <Card title="Recent activity (on-chain)">
          {!data ? (
            <Skeleton className="h-24" />
          ) : data.activity.length === 0 ? (
            <p className="text-sm text-muted">No transactions for this wallet yet.</p>
          ) : (
            <ul className="divide-y divide-line/60 text-sm">
              {data.activity.map((a) => (
                <li key={a.signature} className="flex items-center justify-between gap-3 py-1.5">
                  <ExtLink href={a.explorer} className="num text-xs">
                    {shortAddr(a.signature, 10)}
                  </ExtLink>
                  <span className="flex items-center gap-2">
                    <span className="num text-xs text-muted" title={a.blockTime ? utc(a.blockTime) : undefined}>
                      {a.blockTime && now !== null ? relative(a.blockTime - now) : `slot ${a.slot}`}
                    </span>
                    <Badge tone={a.err ? "bad" : a.status === "finalized" ? "ok" : "info"}>{a.err ? "failed" : a.status}</Badge>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function PositionRow({ p, onAction, busy }: { p: Position; onAction: (k: "claim" | "redeem") => void; busy: boolean }) {
  const claimable = BigInt(p.claimableMicroUsdc) > 0n;
  const redeemable = BigInt(p.redeemablePairsMicro) > 0n;
  const losing = p.status === "resolved" && !claimable;
  return (
    <div className="rounded-md border border-line bg-ink-850 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap gap-1.5">
            <StatusBadge status={p.status} />
            {p.winner && <Badge tone={p.winner === "yes" ? "ok" : "bad"}>Outcome {p.winner.toUpperCase()}</Badge>}
            {claimable && <Badge tone="ok">Claimable</Badge>}
          </div>
          <Link href={`/markets/${p.marketId}`} className="block text-sm hover:text-white">
            {p.question}
          </Link>
        </div>
        <div className="flex gap-2">
          {claimable && (
            <Btn variant="yes" disabled={busy} onClick={() => onAction("claim")}>
              Claim {micro(p.claimableMicroUsdc)} mUSDC
            </Btn>
          )}
          {redeemable && (
            <Btn disabled={busy} onClick={() => onAction("redeem")}>
              Redeem {micro(p.redeemablePairsMicro)} pairs
            </Btn>
          )}
        </div>
      </div>
      <dl className="num mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-faint">YES</dt>
          <dd className="text-ok">{micro(p.yesMicro, 6)}</dd>
        </div>
        <div>
          <dt className="text-faint">NO</dt>
          <dd className="text-no">{micro(p.noMicro, 6)}</dd>
        </div>
        <div>
          <dt className="text-faint">P(YES)</dt>
          <dd>{p.status === "trading" ? pct(p.probabilities?.yes) : "—"}</dd>
        </div>
        <div>
          <dt className="text-faint">{p.status === "resolved" ? "Redeemable value" : "Mark value"}</dt>
          <dd>{micro(p.markValueMicroUsdc)} mUSDC</dd>
        </div>
      </dl>
      {losing && <p className="mt-1 text-[11px] text-faint">Losing-side tokens have no redemption value after resolution.</p>}
    </div>
  );
}

function KeyManagement() {
  const { exportSecret, reset } = useBurner();
  const [shown, setShown] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  return (
    <Card title="Burner key">
      <div className="space-y-2 text-xs text-muted">
        <p>Devnet-only key stored in this browser. Export it to keep access; resetting without exporting abandons the wallet and its test tokens.</p>
        <div className="flex flex-wrap gap-2">
          <Btn onClick={() => setShown((s) => (s ? null : exportSecret()))}>{shown ? "Hide secret" : "Reveal secret (base58)"}</Btn>
          {confirmReset ? (
            <>
              <Btn
                variant="danger"
                onClick={() => {
                  reset();
                  setShown(null);
                  setConfirmReset(false);
                }}
              >
                Confirm reset
              </Btn>
              <Btn onClick={() => setConfirmReset(false)}>Cancel</Btn>
            </>
          ) : (
            <Btn variant="danger" onClick={() => setConfirmReset(true)}>
              Reset wallet
            </Btn>
          )}
        </div>
        {shown && <p className="num break-all rounded border border-warn/40 bg-warn/10 p-2 text-[11px] text-warn">{shown}</p>}
      </div>
    </Card>
  );
}
