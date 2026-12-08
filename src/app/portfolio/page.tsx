import type { Metadata } from "next";

import { PortfolioView } from "@/components/portfolio/portfolio-view";
import { PageTitle } from "@/components/ui";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return (
    <>
      <PageTitle title="Portfolio" sub="Your devnet burner wallet: balances, outcome-token holdings, claims and on-chain activity." />
      <PortfolioView />
    </>
  );
}
