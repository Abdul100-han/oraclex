// Type-only imports: erased at compile time, so no server code reaches the browser bundle.
import type { MarketViewWithStage } from "@/lib/server/market-service";
import type { getPortfolio, getTransactionStatus } from "@/lib/server/portfolio-service";
import type { oracleTelemetry, resolutionView } from "@/lib/server/resolution-service";

/** JSON shape of a market as returned by /api/markets (bigints already strings). */
export type MarketJson = MarketViewWithStage;
export type MarketsResponse = { ok: true; count: number; markets: MarketJson[] };
export type MarketResponse = { ok: true; market: MarketJson };
export type PortfolioJson = Awaited<ReturnType<typeof getPortfolio>>;
export type PortfolioResponse = { ok: true } & PortfolioJson;
export type TxStatusJson = Awaited<ReturnType<typeof getTransactionStatus>>;
export type OracleJson = Awaited<ReturnType<typeof oracleTelemetry>>;
export type ResolutionJson = ReturnType<typeof resolutionView>;
