/**
 * ORACLEX Phase 2 — live devnet resolution & settlement test.
 *
 *   pnpm test:resolution                 # markets 133486514337378 + 246744782914617
 *   pnpm test:resolution --fresh-market  # also run a fresh short-lived SOL/USD market end-to-end
 *
 * A. 133486514337378 (SOL/USD, target 05:27:00Z): evaluates the snapshots captured
 *    DURING its observation window (data/captures/sol-usd-133486514337378.jsonl) with the
 *    deterministic engine, records the earliest valid one, settles on devnet via the
 *    Builder Authority, and verifies the on-chain resolved state. Then proves duplicate
 *    evidence and duplicate settlement are refused.
 * B. 246744782914617 (SOL/USD, target 05:22:00Z): no in-window capture exists → a live
 *    capture is evaluated and must be REJECTED (honest outcome; the market stays unresolved).
 * C. Fresh market (only if A had no in-window evidence, or with --fresh-market):
 *    proves a 30 s market is rejected on-chain (simulation only), creates a ≥300 s market,
 *    captures live in-window evidence, verifies, settles, confirms.
 *
 * Reads the Builder Authority from .env.local (created by `pnpm test:predict`). Key never printed.
 */
import dns from "node:dns";
import net from "node:net";

dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { ComputeBudgetProgram, PublicKey, Transaction } from "@solana/web3.js";
import { CU, mapAnchorError, randomU48 } from "@pm-amm/sdk";

import { AUTHORITY_PUBKEY_ENV, AUTHORITY_SECRET_ENV, parseAuthoritySecretKey } from "../src/config/authority-key";
import { FEEDS, formatScaledPrice } from "../src/config/feeds";
import { solscanTx } from "../src/config/network";
import { type EngineRules, evaluateEvidence, selectEvidence } from "../src/lib/oracle/engine";
import { captureSnapshot, decodePriceUpdateV2, type OracleSnapshot } from "../src/lib/oracle/pyth";
import { assertDevnetConnection, createDevnetContext, createSigningPredictClient } from "../src/lib/predict/client";
import { createOracleMarket } from "../src/lib/predict/create-market";
import { appendRegistryEntry, engineRulesFrom, findRegistryEntry, loadRegistry, type RegistryEntry } from "../src/lib/predict/markets";
import { microUsdc } from "../src/lib/predict/quotes";
import { getResolution, recordEvidence, SettlementError, settleMarket } from "../src/lib/predict/settlement";

const ROOT = path.resolve(__dirname, "..");
const TARGET_A = "133486514337378";
const TARGET_B = "246744782914617";
const FRESH = process.argv.includes("--fresh-market");

const log = (s = "") => console.log(s);
const ok = (s: string) => log(`    ✔ ${s}`);
const info = (s: string) => log(`    · ${s}`);
const sigs: { what: string; sig: string }[] = [];
let assertions = 0;
function assert(cond: unknown, msg: string): asserts cond {
  assertions++;
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000", "");

/** Accepts both the canonical OracleSnapshot JSONL and the first-generation capture format. */
function loadCaptures(file: string): OracleSnapshot[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const o = JSON.parse(line);
      if (o.source === "pyth_receiver_onchain") return o as OracleSnapshot;
      const observedAt = o.blockTime ?? o.serverClock;
      return {
        source: "pyth_receiver_onchain",
        feedKey: o.feed,
        account: o.account,
        owner: o.owner,
        dataBase64: o.dataBase64,
        slot: o.slot,
        observedAt,
        observedAtSource: o.blockTime != null ? "block_time" : "server_clock",
        serverClock: o.serverClock,
      } satisfies OracleSnapshot;
    });
}

function describeRules(e: RegistryEntry) {
  const r = engineRulesFrom(e.rules);
  info(`question: ${e.rules.question}`);
  info(
    `rules: ${r.asset} ${String(r.comparator).toUpperCase()} ${formatScaledPrice(BigInt(r.thresholdPriceScaled), r.exponent)} | ` +
      `window [${r.targetTimestamp - r.preWindowSeconds}, ${r.targetTimestamp + r.postWindowSeconds}] = ` +
      `[${iso(r.targetTimestamp - r.preWindowSeconds)}, ${iso(r.targetTimestamp + r.postWindowSeconds)}] | ` +
      `maxStaleness ${r.maxStalenessSeconds}s | maxConf ${r.maxConfidenceBps}bps | rulesHash ${e.rulesHash.slice(0, 16)}…`,
  );
  return r;
}

function summarize(s: OracleSnapshot, rules: EngineRules, evaluatedAt: number) {
  const r = evaluateEvidence({ rules, snapshot: s, evaluatedAt });
  const o = r.observation;
  return `slot ${s.slot} observedAt ${s.observedAt}(${s.observedAtSource === "block_time" ? "bt" : "srv"}) publishTime ${o?.publishTime} price ${
    o ? formatScaledPrice(BigInt(o.price), o.exponent) : "?"
  } → ${r.status}${r.rejectionReason ? `/${r.rejectionReason}` : `/${r.outcome?.toUpperCase()}`}`;
}

async function settleWithRetry(entry: RegistryEntry, authority: ReturnType<typeof parseAuthoritySecretKey>, ctx: ReturnType<typeof createDevnetContext>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await settleMarket(entry, authority, ctx);
    } catch (e) {
      if (e instanceof SettlementError && e.retryable && attempt < 20) {
        info(`settle attempt ${attempt}: ${e.code} (${e.message}) — retrying in 5s`);
        await sleep(5000);
        continue;
      }
      throw e;
    }
  }
}

async function verifySettled(entry: RegistryEntry, ctx: ReturnType<typeof createDevnetContext>, authority: ReturnType<typeof parseAuthoritySecretKey>) {
  const rec = getResolution(entry.id)!;
  const client = await createSigningPredictClient(authority, ctx);
  const m = await client.fetchMarket(new PublicKey(entry.marketPda));
  const expected = rec.evidence!.outcome === "yes" ? 1 : 2;
  info(`on-chain market ${entry.marketPda}: resolved=${m?.resolved} winningSide=${m?.winningSide} (1=YES, 2=NO)`);
  assert(m?.resolved === true, "on-chain market must be resolved");
  assert(m?.winningSide === expected, `on-chain winningSide ${m?.winningSide} must equal evidence outcome ${expected}`);
  assert(rec.stage === "market_claimable", `stage must be market_claimable (got ${rec.stage})`);
  ok(`on-chain resolved state matches evidence: ${rec.evidence!.outcome.toUpperCase()} → stage market_claimable`);
  info(`lifecycle: ${rec.history.map((h) => h.stage).join(" → ")}`);

  // Duplicate evidence must be refused without writing.
  const live = await captureSnapshot(ctx.connection, FEEDS[entry.rules.asset]);
  const dup = await recordEvidence(entry, live, now());
  assert(dup.recorded === false && dup.evaluation.rejectionReason === "duplicate_evidence", "duplicate evidence must be rejected");
  assert(getResolution(entry.id)!.evidence!.evidenceHash === rec.evidence!.evidenceHash, "stored evidence unchanged");
  ok("duplicate evidence → evidence_rejected/duplicate_evidence, nothing written");

  // Duplicate settlement must not send a second tx.
  const again = await settleMarket(entry, authority, ctx);
  assert(again.stage === "market_claimable" && again.signature === rec.settlement?.signature, "second settle must be a no-op");
  ok(`duplicate settlement → no new tx (returns existing signature ${again.signature ?? "(reconciled)"})`);
}

async function main() {
  log(`ORACLEX test-resolution  ${new Date().toISOString()}  node ${process.version}${FRESH ? "  [--fresh-market]" : ""}`);

  log("\n[0] Devnet + Builder Authority");
  const ctx = createDevnetContext();
  await assertDevnetConnection(ctx.connection);
  ok("genesis hash == devnet");
  const envLocal = path.join(ROOT, ".env.local");
  if (!existsSync(envLocal)) throw new Error(".env.local missing — run `pnpm test:predict` first");
  process.loadEnvFile(envLocal);
  const authority = parseAuthoritySecretKey(process.env[AUTHORITY_SECRET_ENV], process.env[AUTHORITY_PUBKEY_ENV]);
  info(`authority ${authority.publicKey.toBase58()} balance ${(await ctx.connection.getBalance(authority.publicKey)) / 1e9} SOL`);

  // ───────────── A ─────────────
  log(`\n[A] Market ${TARGET_A}`);
  const registry = loadRegistry();
  const a = findRegistryEntry(registry, TARGET_A);
  assert(a, `${TARGET_A} must be in data/oraclex-markets.json`);
  const rulesA = describeRules(a);
  let needFresh = false;
  const prior = getResolution(a.id);
  if (prior?.stage === "market_claimable") {
    info(`already settled earlier: ${prior.settlement?.signature}`);
    await verifySettled(a, ctx, authority);
  } else {
    const captureFile = path.join(ROOT, "data", "captures", `sol-usd-${TARGET_A}.jsonl`);
    const snaps = loadCaptures(captureFile);
    info(`${snaps.length} snapshots captured during the window (${path.relative(ROOT, captureFile)})`);
    const evalAt = now();
    for (const s of snaps) info(`  ${summarize(s, rulesA, evalAt)}`);
    const { chosen } = selectEvidence(rulesA, snaps, evalAt);
    if (chosen) {
      ok(`selected evidence: earliest valid in-window observation (slot ${chosen.snapshot.slot}, publishTime ${chosen.result.observation?.publishTime})`);
      const r = await recordEvidence(a, chosen.snapshot, evalAt);
      assert(r.recorded && r.stage === "oracle_evidence_verified", `evidence must verify (got ${r.stage}/${r.evaluation.rejectionReason})`);
      for (const c of r.evaluation.checks) info(`  [${c.result}] ${c.id}: ${c.detail}`);
      ok(`oracle_evidence_verified → outcome ${r.evaluation.outcome?.toUpperCase()}`);
      const s = await settleWithRetry(a, authority, ctx);
      if (s.signature) {
        sigs.push({ what: `resolveMarket ${a.id} (${s.side.toUpperCase()})`, sig: s.signature });
        ok(`settlement tx ${s.signature}`);
        info(solscanTx(s.signature));
      }
      await verifySettled(a, ctx, authority);
    } else {
      const live = await captureSnapshot(ctx.connection, FEEDS.SOL_USD);
      const r = await recordEvidence(a, live, now());
      info(`no valid in-window capture; live capture → ${r.evaluation.status}/${r.evaluation.rejectionReason}`);
      assert(r.evaluation.status !== "oracle_evidence_verified", "late live capture must not verify");
      needFresh = true;
    }
  }

  // ───────────── B ─────────────
  log(`\n[B] Market ${TARGET_B} (no in-window capture exists)`);
  const b = findRegistryEntry(registry, TARGET_B);
  assert(b, `${TARGET_B} must be in registry`);
  describeRules(b);
  const priorB = getResolution(b.id);
  if (priorB && priorB.stage !== "evidence_rejected" && priorB.stage !== "pending_evidence") {
    info(`stage already ${priorB.stage}; skipping`);
  } else {
    const live = await captureSnapshot(ctx.connection, FEEDS.SOL_USD);
    const r = await recordEvidence(b, live, now());
    info(`live capture: ${summarize(live, engineRulesFrom(b.rules), now())}`);
    assert(r.evaluation.status === "evidence_rejected" && r.evaluation.outcome === null, "late capture must be rejected with no outcome");
    ok(`evidence_rejected/${r.evaluation.rejectionReason} — market NOT resolved (window ${iso(b.rules.targetTimestamp)}..+${b.rules.observationWindowSeconds}s passed uncaptured)`);
    const client = await createSigningPredictClient(authority, ctx);
    const m = await client.fetchMarket(new PublicKey(b.marketPda));
    assert(m && !m.resolved, "market B must remain unresolved on-chain");
    ok("on-chain market B still unresolved (no price invented)");
  }

  // ───────────── C ─────────────
  if (needFresh || FRESH) {
    log("\n[C] Fresh short-lived SOL/USD market");
    const builder = await createSigningPredictClient(authority, ctx);

    // C1. A 30 s market is not possible on-chain — prove it by SIMULATION (no fee, no state).
    const id30 = randomU48();
    const tx30 = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }),
      await builder.ix.initializeMarket({ authority: authority.publicKey, marketId: id30, endTs: now() + 30, name: "OX 30s duration probe", initialPriceBps: 5000, collateralMint: builder.collateralMint }),
    );
    tx30.feePayer = authority.publicKey;
    tx30.recentBlockhash = (await ctx.connection.getLatestBlockhash()).blockhash;
    const sim = await ctx.connection.simulateTransaction(tx30, [authority]);
    const mapped = mapAnchorError({ message: (sim.value.logs ?? []).join("\n") });
    info(`simulate initializeMarket(endTs = now+30): err=${JSON.stringify(sim.value.err)} ${mapped ? `${mapped.name} (${mapped.code})` : ""}`);
    assert(sim.value.err, "a 30 s market must be rejected by the program");
    ok("30 s market rejected on-chain (simulation only) → using the 300 s minimum");

    // C2. Create a ≥300 s market with exact endTs.
    const priceNow = decodePriceUpdateV2(Buffer.from((await captureSnapshot(ctx.connection, FEEDS.SOL_USD)).dataBase64, "base64"));
    const scaled = priceNow.price;
    const threshold = ((scaled + 500_000n) / 1_000_000n) * 1_000_000n; // round to cents
    const target = now() + 330;
    const label = `${iso(target).slice(11, 19)}Z`;
    const onChainName = `OX SOL/USD > $${formatScaledPrice(threshold, -8)} @ ${label}`;
    const created = await createOracleMarket(builder, { name: onChainName, endTs: target, initialPriceBps: 5000, seedLiquidity: microUsdc(20_000_000n) });
    sigs.push({ what: `createMarket fresh SOL/USD (${created.marketId})`, sig: created.signature });
    ok(`created market ${created.marketId} pda ${created.marketPda.toBase58()} endTs ${target} (${iso(target)})`);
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
      seedLiquidityMicroUsdc: "20000000",
      createdAt: new Date().toISOString(),
      createTx: created.signature,
      rules: {
        question: `Will Pyth SOL/USD be > $${formatScaledPrice(threshold, -8)} at ${iso(target)}?`,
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
    const rulesC = describeRules(entry);

    // C3. Before the window: engine must say pending.
    const early = await recordEvidence(entry, await captureSnapshot(ctx.connection, FEEDS.SOL_USD), now());
    info(`pre-window capture → ${early.evaluation.status}/${early.evaluation.rejectionReason}`);
    assert(early.evaluation.status === "pending_evidence", "capture before window must be pending_evidence");

    // C4. Wait for the window and capture live until verified.
    info(`waiting ${target - now()}s for the observation window to open…`);
    while (now() < target) await sleep(2000);
    let verified = false;
    while (now() <= rulesC.targetTimestamp + rulesC.postWindowSeconds + 5) {
      const s = await captureSnapshot(ctx.connection, FEEDS.SOL_USD);
      const r = await recordEvidence(entry, s, now());
      info(`  ${summarize(s, rulesC, now())}`);
      if (r.stage === "oracle_evidence_verified") {
        verified = true;
        ok(`live in-window evidence verified → ${r.evaluation.outcome?.toUpperCase()}`);
        break;
      }
      await sleep(4000);
    }
    assert(verified, "fresh market must obtain in-window evidence");
    const s = await settleWithRetry(entry, authority, ctx);
    if (s.signature) sigs.push({ what: `resolveMarket fresh ${entry.id} (${s.side.toUpperCase()})`, sig: s.signature });
    ok(`settlement tx ${s.signature}`);
    await verifySettled(entry, ctx, authority);
  } else {
    log("\n[C] skipped: market A had valid in-window evidence (use --fresh-market to run anyway)");
  }

  log("\n================ SUMMARY ================");
  for (const s of sigs) log(`tx  ${s.what.padEnd(44)} ${s.sig}`);
  log(`${assertions} assertions passed`);
  log("RESULT: PASS");
}

main().catch((e) => {
  console.error(`\nRESULT: FAIL — ${e instanceof Error ? e.message : String(e)}`);
  for (const s of sigs) console.error(`tx  ${s.what.padEnd(44)} ${s.sig}`);
  process.exitCode = 1;
});
