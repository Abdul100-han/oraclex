"use client";

import Link from "next/link";

import { MarketCard } from "@/components/markets/markets-explorer";
import { RulesCard } from "@/components/markets/rules-card";
import { TradePanel } from "@/components/markets/trade-panel";
import { OracleTelemetry } from "@/components/oracle-telemetry";
import { Card, Notice, Skeleton } from "@/components/ui";
import type { MarketResponse } from "@/lib/client/types";
import { useNow, usePoll } from "@/lib/client/use-poll";

export function MarketDetail({ id }: { id: string }) {
  const { data, error, loading, refresh } = usePoll<MarketResponse>(`/api/markets/${encodeURIComponent(id)}`, 15_000);
  const now = useNow();

  if (loading && !data) return <Skeleton className="h-96" />;
  if (!data) {
    return (
      <div className="space-y-3">
        <Notice tone="bad">{error === "not_found" ? `Market ${id} is not an ORACLEX market.` : `Could not load market: ${error}`}</Notice>
        <Link href="/markets" className="text-sm text-electric hover:underline">
          ← All markets
        </Link>
      </div>
    );
  }
  const m = data.market;
  return (
    <div className="space-y-4">
      <Link href="/markets" className="text-xs text-muted hover:text-fg">
        ← All markets
      </Link>
      {error && <Notice tone="warn">Refresh failed ({error}); showing last good data.</Notice>}
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <MarketCard m={m} now={now} />
          <RulesCard m={m} />
          <OracleTelemetry feed={m.rules.asset} />
        </div>
        <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <Card title="Trade">
            <TradePanel market={m} onTraded={() => void refresh()} />
          </Card>
        </div>
      </div>
    </div>
  );
}
