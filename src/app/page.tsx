import Link from "next/link";

import { MarketsExplorer } from "@/components/markets/markets-explorer";

const STEPS = [
  { k: "Rules", v: "Feed, threshold, comparator & target time are fixed and SHA-256 hashed at creation." },
  { k: "Evidence", v: "A Pyth PriceUpdateV2 account inside the observation window is captured from devnet." },
  { k: "Verify", v: "Owner, feed id, exponent, freshness and confidence are checked with exact integer math." },
  { k: "Settle", v: "The authority signs resolveMarket with the engine's outcome — never a user-supplied side." },
];

export default function Home() {
  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-electric">Pyth-resolved · PREDICT pm-AMM · Devnet</p>
          <h1 className="max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">
            Prediction markets with a receipt for every resolution.
          </h1>
          <p className="max-w-2xl text-muted">
            ORACLEX markets ask one precise question about a Pyth price at one instant. When the target passes, the outcome is derived
            deterministically from on-chain oracle evidence, and the full evidence trail is public.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/markets" className="rounded-md bg-accent px-3.5 py-2 font-medium text-white hover:bg-accent/90">
            Browse markets
          </Link>
          <Link href="/how-it-works" className="rounded-md border border-line px-3.5 py-2 text-muted hover:border-line-strong hover:text-fg">
            How resolution works
          </Link>
        </div>
        <ol className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.k} className="bg-ink-900 p-3.5">
              <p className="num text-[11px] text-faint">0{i + 1}</p>
              <p className="text-sm font-medium">{s.k}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted">{s.v}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">Live markets</h2>
        <MarketsExplorer />
      </section>
    </div>
  );
}
