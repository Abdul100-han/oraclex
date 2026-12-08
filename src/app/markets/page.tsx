import type { Metadata } from "next";

import { MarketsExplorer } from "@/components/markets/markets-explorer";
import { PageTitle } from "@/components/ui";

export const metadata: Metadata = { title: "Markets" };

export default function MarketsPage() {
  return (
    <>
      <PageTitle
        title="Markets"
        sub="Every ORACLEX market has immutable, hashed rules: one Pyth feed, one threshold, one target time. Live probabilities come from the PREDICT pm-AMM on devnet."
      />
      <MarketsExplorer />
    </>
  );
}
