"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { Badge, Notice, ProbBar, Skeleton, StageBadge, StatusBadge } from "@/components/ui";
import { CMP_SYMBOL, micro, pct, relative, usd, utc } from "@/lib/client/format";
import type { MarketJson, MarketsResponse } from "@/lib/client/types";
import { useNow, usePoll } from "@/lib/client/use-poll";

const ASSETS = [
  { v: "all", l: "All assets" },
  { v: "SOL_USD", l: "SOL/USD" },
  { v: "BTC_USD", l: "BTC/USD" },
  { v: "ETH_USD", l: "ETH/USD" },
];
const STATUSES = [
  { v: "all", l: "All statuses" },
  { v: "trading", l: "Trading" },
  { v: "awaiting_resolution", l: "Awaiting resolution" },
  { v: "resolved", l: "Resolved" },
];

export function MarketsExplorer() {
  const { data, error, loading } = usePoll<MarketsResponse>("/api/markets", 15_000);
  const now = useNow();
  const [q, setQ] = useState("");
  const [asset, setAsset] = useState("all");
  const [status, setStatus] = useState("all");

  const markets = useMemo(() => {
    const list = data?.markets ?? [];
    const needle = q.trim().toLowerCase();
    return list
      .filter((m) => (asset === "all" || m.rules.asset === asset) && (status === "all" || m.status === status))
      .filter((m) => !needle || m.question.toLowerCase().includes(needle) || m.id.includes(needle) || m.marketPda.toLowerCase().includes(needle))
      .sort((a, b) => rank(a) - rank(b) || a.rules.targetTimestamp - b.rules.targetTimestamp);
  }, [data, q, asset, status]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-60 flex-1">
          <span className="sr-only">Search markets</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search question, market id or address"
            className="w-full rounded-md border border-line bg-ink-900 py-2 pl-8 pr-3 text-sm placeholder:text-faint focus:border-electric/60 focus:outline-none"
          />
        </label>
        <Select label="Asset" value={asset} onChange={setAsset} options={ASSETS} />
        <Select label="Status" value={status} onChange={setStatus} options={STATUSES} />
      </div>

      {error && <Notice tone="bad">Could not load markets: {error}{data ? " (showing last good data)" : ""}</Notice>}

      {loading && !data ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="h-52" />
          <Skeleton className="h-52" />
        </div>
      ) : markets.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-8 text-center text-sm text-muted">No markets match these filters.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {markets.map((m) => (
            <MarketCard key={m.id} m={m} now={now} />
          ))}
        </div>
      )}
      {data && <p className="num text-right text-[11px] text-faint">{data.count} indexed markets · live devnet state · refreshes every 15s</p>}
    </div>
  );
}

function rank(m: MarketJson) {
  return { trading: 0, awaiting_resolution: 1, resolved: 2, missing: 3 }[m.status];
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { v: string; l: string }[] }) {
  return (
    <label className="text-sm">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-line bg-ink-900 px-2.5 py-2 text-sm focus:border-electric/60 focus:outline-none"
      >
        {options.map((o) => (
          <option key={o.v} value={o.v}>
            {o.l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MarketCard({ m, now }: { m: MarketJson; now: number | null }) {
  const p = m.probabilities;
  const secs = now === null ? m.secondsToTarget : m.rules.targetTimestamp - now;
  return (
    <article className="group flex flex-col rounded-lg border border-line bg-ink-900/80 transition-colors hover:border-line-strong">
      <Link href={`/markets/${m.id}`} className="flex-1 space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent">{m.rules.feedLabel}</Badge>
          <StatusBadge status={m.status} />
          <StageBadge stage={m.resolutionStage} />
          {m.winner && <Badge tone={m.winner === "yes" ? "ok" : "bad"}>Outcome {m.winner.toUpperCase()}</Badge>}
          {!m.integrity.ok && <Badge tone="bad" title={m.integrity.issues.join("; ")}>Integrity issue</Badge>}
        </div>
        <h3 className="text-[15px] font-medium leading-snug group-hover:text-white">{m.question}</h3>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted">Condition</dt>
          <dd className="num text-right">
            price {CMP_SYMBOL[m.rules.comparator]} {usd(m.rules.thresholdPriceScaled, m.rules.exponent)}
          </dd>
          <dt className="text-muted">Target</dt>
          <dd className="num text-right" title={utc(m.rules.targetTimestamp)}>
            {utc(m.rules.targetTimestamp).slice(0, 16)}Z · {relative(secs)}
          </dd>
          <dt className="text-muted">Pool value / vault</dt>
          <dd className="num text-right">
            {m.liquidity ? `${micro(m.liquidity.poolValueMicroUsdc)} / ${micro(m.liquidity.vaultMicroUsdc)} mUSDC` : "—"}
          </dd>
          <dt className="text-muted">Reserves YES / NO</dt>
          <dd className="num text-right">{m.onChain ? `${micro(m.onChain.reserveYes, 0)} / ${micro(m.onChain.reserveNo, 0)}` : "—"}</dd>
        </dl>
        <div className="space-y-1.5">
          <div className="num flex justify-between text-sm">
            <span className="text-ok">YES {pct(p?.yes)}</span>
            <span className="text-no">NO {pct(p?.no)}</span>
          </div>
          <ProbBar yes={p?.yes ?? null} />
        </div>
      </Link>
      <div className="flex items-center justify-between border-t border-line px-4 py-2 text-xs">
        <span className="num text-faint">#{m.id}</span>
        <div className="flex gap-3">
          <Link href={`/resolution/${m.id}`} className="text-muted hover:text-fg">
            Resolution evidence →
          </Link>
          <Link href={`/markets/${m.id}`} className="text-electric hover:underline">
            {m.status === "trading" ? "Trade →" : "Details →"}
          </Link>
        </div>
      </div>
    </article>
  );
}
