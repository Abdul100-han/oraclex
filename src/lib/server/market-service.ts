/**
 * Server-side read service for API routes.
 *
 * - Read-only PREDICT client (no keys).
 * - Short in-process TTL cache + in-flight de-duplication so bursts of API
 *   traffic don't hammer the rate-limited public devnet RPC (429s).
 * - Never calls fetchAllMarkets(): markets come from the local registry and are
 *   read with one batched getMultipleAccountsInfo.
 */
import "server-only";

import { FEED_LIST } from "@/config/feeds";
import { assertDevnetConnection, createDevnetContext, createReadOnlyPredictClient } from "@/lib/predict/client";
import { buildMarketView, fetchLiveMarkets, findRegistryEntry, loadRegistry, type MarketView } from "@/lib/predict/markets";

const TTL_MS = 10_000;

type Entry<T> = { at: number; value: Promise<T> };
const cache = new Map<string, Entry<unknown>>();

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Entry<T> | undefined;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key)); // don't cache failures
  return value;
}

let ctx: ReturnType<typeof createDevnetContext> | null = null;
function getCtx() {
  ctx ??= createDevnetContext(); // validates devnet config before any Connection exists
  return ctx;
}

export async function getHealth() {
  return cached("health", async () => {
    const c = getCtx();
    const started = Date.now();
    const [slot, version] = await Promise.all([c.connection.getSlot("confirmed"), c.connection.getVersion()]);
    const rpcLatencyMs = Date.now() - started;
    await assertDevnetConnection(c.connection);
    const registry = loadRegistry();
    return {
      ok: true as const,
      cluster: c.config.cluster,
      genesisVerified: true,
      rpc: { url: c.config.rpcUrl, slot, solanaCore: version["solana-core"], latencyMs: rpcLatencyMs },
      predict: { programId: c.config.programId, usdcMint: c.config.usdcMint, usdcDecimals: c.config.usdcDecimals },
      feeds: FEED_LIST.map((f) => ({
        key: f.key,
        label: f.label,
        feedId: f.feedId,
        priceAccount: f.devnetPriceAccount,
        exponent: f.exponent,
        maxStalenessSeconds: f.maxStalenessSeconds,
      })),
      markets: { indexed: registry.markets.length },
      checkedAt: new Date().toISOString(),
    };
  });
}

export async function getMarketViews(): Promise<MarketView[]> {
  return cached("markets", async () => {
    const registry = loadRegistry();
    if (registry.markets.length === 0) return [];
    const client = createReadOnlyPredictClient(getCtx());
    const live = await fetchLiveMarkets(client, registry.markets);
    const now = Math.floor(Date.now() / 1000);
    return registry.markets.map((e, i) => buildMarketView(e, live[i], now));
  });
}

/** `id` may be the numeric marketId or the market PDA. Returns null if not an ORACLEX market. */
export async function getMarketView(id: string): Promise<MarketView | null> {
  const entry = findRegistryEntry(loadRegistry(), id);
  if (!entry) return null;
  return cached(`market:${entry.id}`, async () => {
    const client = createReadOnlyPredictClient(getCtx());
    const [live] = await fetchLiveMarkets(client, [entry]);
    return buildMarketView(entry, live);
  });
}
