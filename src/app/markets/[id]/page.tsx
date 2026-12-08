import type { Metadata } from "next";
import { Suspense } from "react";

import { MarketDetail } from "@/components/markets/market-detail";
import { Skeleton } from "@/components/ui";

export const metadata: Metadata = { title: "Market" };

export default function MarketPage({ params }: PageProps<"/markets/[id]">) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <MarketDetailShell params={params} />
    </Suspense>
  );
}

async function MarketDetailShell({ params }: { params: PageProps<"/markets/[id]">["params"] }) {
  const { id } = await params;
  return <MarketDetail id={id} />;
}
