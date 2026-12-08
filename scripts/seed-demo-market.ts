/**
 * One-off: create ONE fresh SOL/USD ORACLEX demo market on Solana DEVNET.
 *
 *   pnpm seed:demo
 *
 * - Reference threshold = current on-chain Pyth SOL/USD price (devnet Receiver
 *   account), rounded to the cent. Refuses to run if that price is stale.
 * - Target = next whole UTC hour + 24 h (on-chain endTs == rules.targetTimestamp).
 * - Signed by the Builder Authority from .env.local (key never printed).
 * - Appends the immutable, hashed rules to data/oraclex-markets.json.
 */
import dns from "node:dns";
import net from "node:net";

dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

import { existsSync } from "node:fs";
import path from "node:path";

import { AUTHORITY_PUBKEY_ENV, AUTHORITY_SECRET_ENV, parseAuthoritySecretKey } from "../src/config/authority-key";
import { FEEDS, formatScaledPrice } from "../src/config/feeds";
import { solscanAccount, solscanTx } from "../src/config/network";
import { captureSnapshot, decodePriceUpdateV2 } from "../src/lib/oracle/pyth";
import { assertDevnetConnection, createDevnetContext, createSigningPredictClient } from "../src/lib/predict/client";
import { createOracleMarket } from "../src/lib/predict/create-market";
import { appendRegistryEntry } from "../src/lib/predict/markets";
import { microUsdc } from "../src/lib/predict/quotes";

const SEED_LIQUIDITY = 50_000_000n; // 50 mUSDC
const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000", "");

async function main() {
  const envLocal = path.resolve(__dirname, "..", ".env.local");
  if (!existsSync(envLocal)) throw new Error(".env.local missing");
  process.loadEnvFile(envLocal);
  const authority = parseAuthoritySecretKey(process.env[AUTHORITY_SECRET_ENV], process.env[AUTHORITY_PUBKEY_ENV]);

  const ctx = createDevnetContext();
  await assertDevnetConnection(ctx.connection);
  console.log(`devnet genesis verified · authority ${authority.publicKey.toBase58()}`);
  console.log(`authority balance: ${(await ctx.connection.getBalance(authority.publicKey)) / 1e9} SOL`);

  // Reference price from the on-chain Pyth Receiver account (must be fresh).
  const snap = await captureSnapshot(ctx.connection, FEEDS.SOL_USD);
  const upd = decodePriceUpdateV2(Buffer.from(snap.dataBase64, "base64"));
  const age = snap.observedAt - Number(upd.publishTime);
  console.log(`Pyth SOL/USD: $${formatScaledPrice(upd.price, upd.exponent)} ± $${formatScaledPrice(upd.conf, upd.exponent)} · publishTime ${iso(Number(upd.publishTime))} · age ${age}s · slot ${snap.slot}`);
  if (age < 0 || age > FEEDS.SOL_USD.maxStalenessSeconds) throw new Error(`reference price stale (${age}s > ${FEEDS.SOL_USD.maxStalenessSeconds}s) — refusing`);
  const threshold = ((upd.price + 500_000n) / 1_000_000n) * 1_000_000n; // round to cents

  const nowSec = Math.floor(Date.now() / 1000);
  const target = (Math.floor(nowSec / 3600) + 1) * 3600 + 24 * 3600;
  const label = `${iso(target).slice(0, 16)}Z`;
  const onChainName = `OX SOL/USD > $${formatScaledPrice(threshold, -8)} @ ${label}`;

  const builder = await createSigningPredictClient(authority, ctx);
  const created = await createOracleMarket(builder, { name: onChainName, endTs: target, initialPriceBps: 5000, seedLiquidity: microUsdc(SEED_LIQUIDITY) });

  const st = await ctx.connection.getSignatureStatus(created.signature, { searchTransactionHistory: true });
  if (!st.value || st.value.err || !["confirmed", "finalized"].includes(st.value.confirmationStatus ?? "")) {
    throw new Error(`create tx not confirmed: ${JSON.stringify(st.value)}`);
  }

  const entry = appendRegistryEntry({
    id: String(created.marketId),
    marketPda: created.marketPda.toBase58(),
    marketId: String(created.marketId),
    yesMint: created.yesMint.toBase58(),
    noMint: created.noMint.toBase58(),
    vault: created.vault.toBase58(),
    authority: created.authority.toBase58(),
    onChainName,
    initialPriceBps: 5000,
    seedLiquidityMicroUsdc: SEED_LIQUIDITY.toString(),
    createdAt: new Date().toISOString(),
    createTx: created.signature,
    rules: {
      question: `Will Pyth SOL/USD be > $${formatScaledPrice(threshold, -8)} at ${label}?`,
      asset: "SOL_USD",
      feedId: FEEDS.SOL_USD.feedId,
      priceAccount: FEEDS.SOL_USD.devnetPriceAccount,
      exponent: -8,
      targetTimestamp: target,
      observationWindowSeconds: 120,
      preWindowSeconds: 0,
      comparator: "gt",
      thresholdPriceScaled: threshold.toString(),
      maxStalenessSeconds: FEEDS.SOL_USD.maxStalenessSeconds,
      maxConfidenceBps: 100,
    },
  });

  console.log("\n✔ DEMO MARKET CREATED (devnet)");
  console.log(`  market id   ${entry.id}`);
  console.log(`  market PDA  ${entry.marketPda}  ${solscanAccount(entry.marketPda)}`);
  console.log(`  question    ${entry.rules.question}`);
  console.log(`  threshold   ${threshold} (exp -8) · target ${target} (${iso(target)})`);
  console.log(`  YES / NO    ${entry.yesMint} / ${entry.noMint}`);
  console.log(`  rules hash  ${entry.rulesHash}`);
  console.log(`  create tx   ${created.signature} (${st.value.confirmationStatus}, slot ${st.value.slot})`);
  console.log(`  solscan     ${solscanTx(created.signature)}`);
}

main().catch((e) => {
  console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
