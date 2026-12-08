"use client";

import { Check, Minus, X } from "lucide-react";
import Link from "next/link";

import { Badge, Card, ExtLink, Notice, Row, Skeleton, StageBadge } from "@/components/ui";
import { CMP_SYMBOL, shortAddr, solscanAccount, solscanTx, usd, utc } from "@/lib/client/format";
import type { ResolutionJson } from "@/lib/client/types";
import { usePoll } from "@/lib/client/use-poll";

const FLOW = [
  { id: "pending_evidence", label: "Pending evidence" },
  { id: "oracle_evidence_verified", label: "Evidence verified" },
  { id: "settlement_submitted", label: "Settlement submitted" },
  { id: "settlement_confirmed", label: "Settlement confirmed" },
  { id: "market_claimable", label: "Claimable" },
];

export function ResolutionExplorer({ id }: { id: string }) {
  const { data, error, loading } = usePoll<{ ok: true; resolution: ResolutionJson }>(`/api/resolution/${encodeURIComponent(id)}`, 20_000);
  if (loading && !data) return <Skeleton className="h-96" />;
  if (!data) {
    return <Notice tone="bad">{error === "not_found" ? `Market ${id} is not an ORACLEX market.` : `Could not load resolution: ${error}`}</Notice>;
  }
  const r = data.resolution;
  const result = r.evidence?.result ?? r.lastAttempt?.result ?? null;
  const snapshot = r.evidence?.snapshot ?? r.lastAttempt?.snapshot ?? null;
  const obs = result?.observation ?? null;
  const cmp = result?.comparison ?? null;
  const confBps = obs && BigInt(obs.price) > 0n ? Number((BigInt(obs.conf) * 1_000_000n) / BigInt(obs.price)) / 100 : null;
  const outcome = r.evidence?.outcome ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Link href={`/markets/${r.marketId}`} className="text-muted hover:text-fg">
          ← Market #{r.marketId}
        </Link>
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <StageBadge stage={r.stage} />
          {outcome && <Badge tone={outcome === "yes" ? "ok" : "bad"}>Outcome {outcome.toUpperCase()}</Badge>}
          <Badge tone={r.observationWindow.state === "open" ? "warn" : "muted"}>Window {r.observationWindow.state.replace("_", " ")}</Badge>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{r.rules.question}</h1>
        {r.note && <p className="text-sm text-muted">{r.note}</p>}
      </div>

      <Stepper stage={r.stage} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Rule vs. observation">
          <dl>
            <Row k="Condition">
              price {CMP_SYMBOL[r.rules.comparator]} {usd(r.rules.thresholdPriceScaled, r.rules.exponent, 8)}
            </Row>
            <Row k="Observed price">{obs ? usd(obs.price, obs.exponent, 8) : "—"}</Row>
            <Row k="Comparison">
              {cmp ? <span className={cmp.holds ? "text-ok" : "text-no"}>{cmp.holds ? "holds → YES" : "fails → NO"}</span> : "—"}
            </Row>
            <Row k="Confidence ±">
              {obs ? (
                <>
                  {usd(obs.conf, obs.exponent, 6)}{" "}
                  <span className={confBps !== null && confBps <= r.rules.maxConfidenceBps ? "text-ok" : "text-bad"}>
                    ({confBps?.toFixed(2)} bps / max {r.rules.maxConfidenceBps})
                  </span>
                </>
              ) : (
                "—"
              )}
            </Row>
            <Row k="Target time">{utc(r.rules.targetTimestamp)}</Row>
            <Row k="Window">
              {utc(r.observationWindow.start).slice(11)} → {utc(r.observationWindow.end).slice(11)}
            </Row>
            <Row k="Evidence publishTime">
              {obs ? (
                <>
                  {utc(Number(obs.publishTime))}{" "}
                  <span className="text-faint">
                    ({Number(obs.publishTime) - r.rules.targetTimestamp >= 0 ? "+" : ""}
                    {Number(obs.publishTime) - r.rules.targetTimestamp}s vs target)
                  </span>
                </>
              ) : (
                "—"
              )}
            </Row>
            <Row k="Captured at">{snapshot ? `${utc(snapshot.observedAt)} · slot ${snapshot.slot}` : "—"}</Row>
          </dl>
        </Card>
        <Card title="Oracle source">
          <dl>
            <Row k="Provider">Pyth (push oracle, Receiver account)</Row>
            <Row k="Feed id">
              <span title={r.rules.feedId}>0x{shortAddr(r.rules.feedId, 8)}</span>
            </Row>
            <Row k="Price account">
              <ExtLink href={solscanAccount(r.rules.priceAccount)}>{shortAddr(r.rules.priceAccount, 6)}</ExtLink>
            </Row>
            <Row k="Account owner">{snapshot ? shortAddr(snapshot.owner, 6) : "—"}</Row>
            <Row k="Verification level">{obs ? (obs.verificationLevel as { kind?: string }).kind ?? JSON.stringify(obs.verificationLevel) : "—"}</Row>
            <Row k="Exponent">{r.rules.exponent}</Row>
            <Row k="Max staleness">{r.rules.maxStalenessSeconds}s</Row>
            <Row k="Rules hash">
              <span title={r.rules.rulesHash}>{shortAddr(r.rules.rulesHash, 10)}</span>
            </Row>
            <Row k="Evidence hash">{r.evidence ? <span title={r.evidence.evidenceHash}>{shortAddr(r.evidence.evidenceHash, 10)}</span> : "—"}</Row>
          </dl>
        </Card>
      </div>

      <Card title="Settlement">
        {r.settlement ? (
          <dl>
            <Row k="Side submitted">
              <span className={r.settlement.side === "yes" ? "text-ok" : "text-no"}>{r.settlement.side.toUpperCase()} (from engine outcome)</span>
            </Row>
            <Row k="Signature">
              {r.settlement.signature ? <ExtLink href={solscanTx(r.settlement.signature)}>{shortAddr(r.settlement.signature, 12)}</ExtLink> : "—"}
            </Row>
            <Row k="Confirmed slot">{r.settlement.confirmedSlot ?? "—"}</Row>
            <Row k="On-chain check">
              {r.settlement.onChain ? (
                <span className="text-ok">
                  resolved={String(r.settlement.onChain.resolved)} winningSide={r.settlement.onChain.winningSide} ({r.settlement.onChain.winningSide === 1 ? "YES" : "NO"})
                </span>
              ) : (
                "pending"
              )}
            </Row>
          </dl>
        ) : (
          <p className="text-sm text-muted">
            {r.stage === "evidence_rejected"
              ? "Not settled: no valid evidence exists for the observation window. The market will not be resolved from invalid data."
              : "Not settled yet. Settlement is only submitted after evidence is verified and the market has expired."}
          </p>
        )}
      </Card>

      {result && (
        <Card
          title={`Validation checks${r.evidence ? "" : " (last attempt)"}`}
          right={result.rejectionReason ? <Badge tone="bad">{result.rejectionReason}</Badge> : <Badge tone="ok">all passed</Badge>}
        >
          <ul className="divide-y divide-line/60">
            {result.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-2 py-1.5 text-xs">
                {c.result === "pass" ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-ok" />
                ) : c.result === "fail" ? (
                  <X className="mt-0.5 size-3.5 shrink-0 text-bad" />
                ) : (
                  <Minus className="mt-0.5 size-3.5 shrink-0 text-faint" />
                )}
                <span className="num w-56 shrink-0 text-muted">{c.id}</span>
                <span className="min-w-0 break-all">{c.detail}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {snapshot && (
        <Card title="Raw evidence">
          <details className="text-xs">
            <summary className="cursor-pointer text-muted">PriceUpdateV2 account data (base64) — re-decode to verify independently</summary>
            <p className="num mt-2 break-all rounded bg-ink-850 p-2 text-[11px] text-muted">{snapshot.dataBase64}</p>
          </details>
        </Card>
      )}

      <Card title="Lifecycle history">
        {r.history.length === 0 ? (
          <p className="text-sm text-muted">No resolution activity recorded yet.</p>
        ) : (
          <ol className="space-y-1.5 text-xs">
            {r.history.map((h, i) => (
              <li key={i} className="flex gap-3">
                <span className="num w-40 shrink-0 text-faint">{h.at.replace("T", " ").slice(0, 19)}Z</span>
                <StageBadge stage={h.stage} />
                <span className="min-w-0 break-all text-muted">{h.note}</span>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

function Stepper({ stage }: { stage: string }) {
  const rejected = stage === "evidence_rejected";
  const idx = rejected ? 0 : FLOW.findIndex((f) => f.id === stage);
  return (
    <ol className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-5">
      {FLOW.map((f, i) => {
        const done = !rejected && i <= idx;
        const isRejectPoint = rejected && i === 1;
        return (
          <li key={f.id} className={`bg-ink-900 px-3 py-2.5 ${i === idx && !rejected ? "bg-ink-850" : ""}`}>
            <p className={`num text-[10px] ${done ? "text-ok" : isRejectPoint ? "text-bad" : "text-faint"}`}>
              {done ? "✓" : isRejectPoint ? "✕" : "○"} 0{i + 1}
            </p>
            <p className={`text-xs ${done ? "text-fg" : isRejectPoint ? "text-bad" : "text-muted"}`}>{isRejectPoint ? "Evidence rejected" : f.label}</p>
          </li>
        );
      })}
    </ol>
  );
}
