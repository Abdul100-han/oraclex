import { ExternalLink as ExtIcon } from "lucide-react";
import type { ReactNode } from "react";

export type Tone = "ok" | "warn" | "bad" | "info" | "accent" | "muted";

const TONE: Record<Tone, string> = {
  ok: "border-ok/30 bg-ok/10 text-ok",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  info: "border-electric/30 bg-electric/10 text-electric",
  accent: "border-accent/30 bg-accent/10 text-accent",
  muted: "border-line-strong bg-ink-800 text-muted",
};

export function Badge({ tone = "muted", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide ${TONE[tone]}`}>
      {children}
    </span>
  );
}

export const STAGE_META: Record<string, { label: string; tone: Tone }> = {
  pending_evidence: { label: "Pending evidence", tone: "warn" },
  evidence_rejected: { label: "Evidence rejected", tone: "bad" },
  oracle_evidence_verified: { label: "Evidence verified", tone: "ok" },
  settlement_submitted: { label: "Settlement submitted", tone: "warn" },
  settlement_confirmed: { label: "Settlement confirmed", tone: "ok" },
  market_claimable: { label: "Claimable", tone: "ok" },
};

export const STATUS_META: Record<string, { label: string; tone: Tone }> = {
  trading: { label: "Trading", tone: "info" },
  awaiting_resolution: { label: "Awaiting resolution", tone: "warn" },
  resolved: { label: "Resolved", tone: "ok" },
  missing: { label: "Not found on-chain", tone: "bad" },
};

export function StageBadge({ stage }: { stage: string }) {
  const m = STAGE_META[stage] ?? { label: stage, tone: "muted" as Tone };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function StatusBadge({ status }: { status: string }) {
  const m = STATUS_META[status] ?? { label: status, tone: "muted" as Tone };
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function Card({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-line bg-ink-900/80 ${className}`}>
      {(title || right) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</h2>
          {right}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Row({ k, children, mono = true }: { k: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/60 py-1.5 text-sm last:border-0">
      <dt className="shrink-0 text-muted">{k}</dt>
      <dd className={`min-w-0 truncate text-right ${mono ? "num" : ""}`}>{children}</dd>
    </div>
  );
}

export function ExtLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 text-electric hover:underline ${className}`}>
      {children}
      <ExtIcon className="size-3" aria-hidden />
    </a>
  );
}

export function ProbBar({ yes }: { yes: number | null }) {
  if (yes === null) return <div className="h-1.5 rounded bg-ink-800" />;
  const y = Math.max(0, Math.min(1, yes)) * 100;
  return (
    <div className="flex h-1.5 overflow-hidden rounded bg-ink-800" aria-label={`YES ${y.toFixed(1)}%`}>
      <div className="bg-ok/80" style={{ width: `${y}%` }} />
      <div className="bg-no/70" style={{ width: `${100 - y}%` }} />
    </div>
  );
}

export function Notice({ tone = "warn", children }: { tone?: Tone; children: ReactNode }) {
  return <div className={`rounded-md border px-3 py-2 text-sm ${TONE[tone]} normal-case`}>{children}</div>;
}

export function Skeleton({ className = "h-24" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg border border-line bg-ink-900 ${className}`} />;
}

export function PageTitle({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
    </div>
  );
}
