import { Card, ExtLink, Row } from "@/components/ui";
import { CMP_SYMBOL, CMP_WORD, shortAddr, solscanAccount, usd, utc } from "@/lib/client/format";
import type { MarketJson } from "@/lib/client/types";

export function RulesCard({ m }: { m: MarketJson }) {
  const r = m.rules;
  const pre = r.preWindowSeconds ?? 0;
  return (
    <Card title="Immutable resolution rules">
      <p className="mb-3 text-sm leading-relaxed text-muted">
        Resolves <span className="text-ok">YES</span> if the Pyth {m.rules.feedLabel} price published between{" "}
        <span className="num text-fg">{utc(r.targetTimestamp - pre)}</span> and{" "}
        <span className="num text-fg">{utc(r.targetTimestamp + r.observationWindowSeconds)}</span> is {CMP_WORD[r.comparator]}{" "}
        <span className="num text-fg">{usd(r.thresholdPriceScaled, r.exponent)}</span>, otherwise <span className="text-no">NO</span>. Evidence must be fresh (≤{" "}
        {r.maxStalenessSeconds}s), fully verified, and have confidence ≤ {r.maxConfidenceBps} bps of price — or the market is not settled.
      </p>
      <dl>
        <Row k="Feed">{m.rules.feedLabel}</Row>
        <Row k="Pyth feed id">
          <span title={r.feedId}>0x{shortAddr(r.feedId, 8)}</span>
        </Row>
        <Row k="Price account">
          <ExtLink href={solscanAccount(r.priceAccount)}>{shortAddr(r.priceAccount, 6)}</ExtLink>
        </Row>
        <Row k="Condition">
          price {CMP_SYMBOL[r.comparator]} {usd(r.thresholdPriceScaled, r.exponent, 8)} (exp {r.exponent})
        </Row>
        <Row k="Target time">
          {utc(r.targetTimestamp)} <span className="text-faint">({r.targetTimestamp})</span>
        </Row>
        <Row k="Observation window">
          −{pre}s / +{r.observationWindowSeconds}s
        </Row>
        <Row k="Max staleness / confidence">
          {r.maxStalenessSeconds}s / {r.maxConfidenceBps} bps
        </Row>
        <Row k="Rules hash (sha256)">
          <span title={r.rulesHash}>{shortAddr(r.rulesHash, 10)}</span>
        </Row>
        <Row k="Market PDA">
          <ExtLink href={m.links.market}>{shortAddr(m.marketPda, 6)}</ExtLink>
        </Row>
        <Row k="Vault">
          <ExtLink href={m.links.vault}>vault</ExtLink>
        </Row>
        <Row k="YES / NO mints">
          <ExtLink href={solscanAccount(m.mints.yes)}>{shortAddr(m.mints.yes)}</ExtLink> /{" "}
          <ExtLink href={solscanAccount(m.mints.no)}>{shortAddr(m.mints.no)}</ExtLink>
        </Row>
        {m.onChain && (
          <Row k="Resolver authority">
            <ExtLink href={solscanAccount(m.onChain.authority)}>{shortAddr(m.onChain.authority, 6)}</ExtLink>
          </Row>
        )}
      </dl>
      {!m.integrity.ok && <p className="mt-2 text-xs text-bad">Integrity issues: {m.integrity.issues.join("; ")}</p>}
    </Card>
  );
}
