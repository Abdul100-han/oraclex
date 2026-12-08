"use client";

import { Badge, Card, ExtLink, Notice, Row, Skeleton } from "@/components/ui";
import { relative, shortAddr, solscanAccount, usd, utc } from "@/lib/client/format";
import type { OracleJson } from "@/lib/client/types";
import { useNow, usePoll } from "@/lib/client/use-poll";

/** Live Pyth Receiver account telemetry from /api/oracle/[feed] (display only — not a market decision). */
export function OracleTelemetry({ feed }: { feed: string }) {
  const { data, error, loading } = usePoll<{ ok: true } & OracleJson>(`/api/oracle/${feed}`, 15_000);
  const now = useNow();
  const p = data?.price;
  const confBps = p && BigInt(p.price) > 0n ? Number((BigInt(p.conf) * 1_000_000n) / BigInt(p.price)) / 100 : null;
  const fresh = data?.ageSeconds !== null && data?.ageSeconds !== undefined && data.ageSeconds <= data.feed.maxStalenessSeconds;
  return (
    <Card
      title="Pyth telemetry (live)"
      right={data ? <Badge tone={data.preview.valid ? "ok" : fresh ? "warn" : "bad"}>{data.preview.valid ? "Fresh & valid" : (data.preview.rejectionReason ?? "invalid")}</Badge> : null}
    >
      {error && <Notice tone="bad">Oracle read failed: {error}</Notice>}
      {loading && !data ? (
        <Skeleton className="h-40" />
      ) : data && p ? (
        <dl>
          <Row k="Price">{usd(p.price, p.exponent, 4)}</Row>
          <Row k="Confidence ±">
            {usd(p.conf, p.exponent, 4)} {confBps !== null && <span className="text-muted">({confBps.toFixed(2)} bps)</span>}
          </Row>
          <Row k="Publish time">{utc(Number(p.publishTime))}</Row>
          <Row k="Age at read">
            <span className={fresh ? "text-ok" : "text-bad"}>
              {data.ageSeconds}s {fresh ? "≤" : ">"} {data.feed.maxStalenessSeconds}s max
            </span>
          </Row>
          <Row k="Verification">{typeof p.verificationLevel === "object" ? (p.verificationLevel as { kind: string }).kind : String(p.verificationLevel)}</Row>
          <Row k="Account">
            <ExtLink href={solscanAccount(data.feed.account)}>{shortAddr(data.feed.account, 6)}</ExtLink>
          </Row>
          <Row k="Read at slot">
            {data.account.slot}
            {now !== null && ` · ${relative(data.account.observedAt - now)}`}
          </Row>
        </dl>
      ) : (
        data && <Notice tone="bad">Account not decodable as PriceUpdateV2.</Notice>
      )}
      <p className="mt-2 text-[10px] text-faint">Current-account preview for context only. Resolution uses evidence captured inside the market&apos;s observation window.</p>
    </Card>
  );
}
