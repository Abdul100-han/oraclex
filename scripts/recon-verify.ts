/**
 * ORACLEX Phase 0 — read-only Devnet reconnaissance.
 *
 *   pnpm recon            (= tsx scripts/recon-verify.ts)
 *
 * Guarantees: no secret key is loaded, no transaction is built, signed, sent or
 * simulated. Only JSON-RPC reads (getVersion, getSlot, getGenesisHash,
 * getAccountInfo, getMultipleAccounts, getProgramAccounts with dataSlice).
 *
 * Exit code 0 = no FAIL (WARNs allowed), 1 = at least one FAIL.
 */
import dns from "node:dns";
import net from "node:net";

// WSL / broken-IPv6 hosts: Node's Happy-Eyeballs (250 ms per address) times out
// before IPv4 is tried. Prefer IPv4 and disable family auto-selection.
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

import { Connection, PublicKey } from "@solana/web3.js";
import { getMint, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import pmAmmIdl from "@pm-amm/sdk/idl/pm_amm.json";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";

import {
  assertDevnetCollateralMint,
  assertDevnetGenesis,
  assertDevnetRpcUrl,
  DevnetOnlyError,
  FORBIDDEN_MAINNET_USDC_MINT,
  GENESIS_HASH,
  loadNetworkConfig,
  PREDICT_PROGRAM_ID,
  USDC_DECIMALS,
} from "../src/config/network";
import {
  FEED_LIST as FEEDS,
  PYTH_PUSH_ORACLE_PROGRAM_ID,
  PYTH_RECEIVER_PROGRAM_ID,
  PYTH_SPONSORED_SHARD_ID,
  pythToNumber,
} from "../src/config/feeds";
import { marketState, minOutput, quoteSwap } from "../src/lib/pm-amm/pm-amm-helpers";

// ───────────────────────────── reporting ─────────────────────────────
type Level = "PASS" | "WARN" | "FAIL" | "INFO";
const results: { level: Level; check: string; detail: string }[] = [];
function report(level: Level, check: string, detail = ""): void {
  results.push({ level, check, detail });
  console.log(`${level.padEnd(4)}  ${check}${detail ? ` — ${detail}` : ""}`);
}
const section = (t: string) => console.log(`\n== ${t} ==`);
const errMsg = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

async function step(check: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch (e) {
    report("FAIL", check, errMsg(e));
  }
}

// ───────────────────────────── constants ─────────────────────────────
const BPF_UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const MARKET_DISCRIMINATOR = Buffer.from(
  (pmAmmIdl as { accounts: { name: string; discriminator: number[] }[] }).accounts.find((a) => a.name === "Market")!
    .discriminator,
);
const DOCUMENTED_MARKET_SIZE = 443; // hackathon.md / llms.txt: fetchAllMarkets(443)
// sha256("account:PriceUpdateV2")[0..8]
const PRICE_UPDATE_V2_DISCRIMINATOR = Buffer.from("22f123639d7ef4cd", "hex");

/** Size of the Market struct per the bundled IDL (8-byte discriminator + packed fields). */
function idlMarketSize(): number {
  const sizes: Record<string, number> = { u8: 1, i8: 1, bool: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16, pubkey: 32 };
  const t = (pmAmmIdl as { types: { name: string; type: { fields: { type: unknown }[] } }[] }).types.find(
    (x) => x.name === "Market",
  )!;
  return t.type.fields.reduce<number>((n, f) => {
    if (typeof f.type === "string") return n + sizes[f.type];
    const arr = (f.type as { array?: [string, number] }).array;
    if (arr) return n + sizes[arr[0]] * arr[1];
    throw new Error(`unsized IDL field type ${JSON.stringify(f.type)}`);
  }, 8);
}

/** Raw JSON-RPC (used where web3.js v1 hides fields such as `space`). */
async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (res.status === 429 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error) throw new Error(`${method}: ${body.error.code} ${body.error.message}`);
    return body.result as T;
  }
}

/** Manual PriceUpdateV2 decode (layout from @pythnetwork/pyth-solana-receiver@0.17.0 IDL). */
function decodePriceUpdateV2(data: Buffer) {
  if (!data.subarray(0, 8).equals(PRICE_UPDATE_V2_DISCRIMINATOR)) throw new Error("not a PriceUpdateV2 account");
  let o = 8;
  const writeAuthority = new PublicKey(data.subarray(o, o + 32)).toBase58();
  o += 32;
  const vlTag = data.readUInt8(o);
  o += 1;
  let verificationLevel: string;
  if (vlTag === 0) {
    verificationLevel = `Partial(numSignatures=${data.readUInt8(o)})`;
    o += 1;
  } else if (vlTag === 1) verificationLevel = "Full";
  else throw new Error(`unknown VerificationLevel tag ${vlTag}`);
  const feedId = data.subarray(o, o + 32).toString("hex");
  o += 32;
  const price = data.readBigInt64LE(o);
  o += 8;
  const conf = data.readBigUInt64LE(o);
  o += 8;
  const exponent = data.readInt32LE(o);
  o += 4;
  const publishTime = data.readBigInt64LE(o);
  o += 8;
  const prevPublishTime = data.readBigInt64LE(o);
  o += 8;
  const emaPrice = data.readBigInt64LE(o);
  o += 8;
  const emaConf = data.readBigUInt64LE(o);
  o += 8;
  const postedSlot = data.readBigUInt64LE(o);
  return { writeAuthority, verificationLevel, feedId, price, conf, exponent, publishTime, prevPublishTime, emaPrice, emaConf, postedSlot };
}

// ───────────────────────────── main ─────────────────────────────
async function main(): Promise<void> {
  console.log(`ORACLEX recon-verify  ${new Date().toISOString()}  node ${process.version}`);
  console.log("Mode: READ-ONLY (no keypair loaded, no transactions)");

  // 1. Config validation ---------------------------------------------------
  section("1. Devnet config");
  const cfg = loadNetworkConfig(process.env);
  report("PASS", "loadNetworkConfig()", `cluster=${cfg.cluster} rpc=${cfg.rpcUrl}`);
  report(cfg.programId === PREDICT_PROGRAM_ID ? "PASS" : "FAIL", "program id constant", cfg.programId);
  report(cfg.usdcDecimals === 6 ? "PASS" : "FAIL", "mUSDC decimals constant", String(cfg.usdcDecimals));
  const idlAddress = (pmAmmIdl as { address: string }).address;
  report(idlAddress === PREDICT_PROGRAM_ID ? "PASS" : "WARN", "SDK bundled IDL address == program id", idlAddress);

  // guard self-tests: each MUST throw
  const mustThrow: [string, () => unknown][] = [
    ["rejects mainnet RPC URL", () => assertDevnetRpcUrl("https://api.mainnet-beta.solana.com")],
    ["rejects testnet RPC URL", () => assertDevnetRpcUrl("https://api.testnet.solana.com")],
    ["rejects mainnet USDC mint", () => assertDevnetCollateralMint(FORBIDDEN_MAINNET_USDC_MINT)],
    ["rejects mainnet genesis hash", () => assertDevnetGenesis(GENESIS_HASH["mainnet-beta"])],
    ["rejects foreign program id via env", () => loadNetworkConfig({ NEXT_PUBLIC_PREDICT_PROGRAM_ID: "11111111111111111111111111111111" })],
  ];
  for (const [name, fn] of mustThrow) {
    try {
      fn();
      report("FAIL", `guard ${name}`, "did not throw");
    } catch (e) {
      report("PASS", `guard ${name}`, e instanceof DevnetOnlyError ? "DevnetOnlyError" : (e as Error).name);
    }
  }

  const connection = new Connection(cfg.rpcUrl, { commitment: "confirmed" });
  const programId = new PublicKey(cfg.programId);
  const usdcMint = new PublicKey(cfg.usdcMint);

  // 2. RPC connectivity ----------------------------------------------------
  section("2. RPC connectivity");
  let rpcOk = false;
  await step("getVersion", async () => {
    const v = await connection.getVersion();
    report("PASS", "getVersion", JSON.stringify(v));
  });
  await step("getSlot", async () => {
    const t0 = Date.now();
    const slot = await connection.getSlot("confirmed");
    report("PASS", "getSlot", `slot=${slot} (${Date.now() - t0} ms)`);
    rpcOk = true;
  });
  await step("getGenesisHash", async () => {
    const g = await connection.getGenesisHash();
    assertDevnetGenesis(g);
    report("PASS", "getGenesisHash == devnet", g);
  });
  if (!rpcOk) {
    report("FAIL", "RPC unreachable", "skipping on-chain checks");
    return;
  }

  // 3. PREDICT program -----------------------------------------------------
  section("3. PREDICT program account");
  await step("program account", async () => {
    const info = await connection.getAccountInfo(programId);
    if (!info) throw new Error("program account not found on devnet");
    report(info.executable ? "PASS" : "FAIL", "program exists & executable", `owner=${info.owner.toBase58()} lamports=${info.lamports}`);
    if (info.owner.toBase58() === BPF_UPGRADEABLE_LOADER && info.data.length >= 36) {
      const programData = new PublicKey(info.data.subarray(4, 36));
      const pd = await connection.getAccountInfo(programData, { dataSlice: { offset: 0, length: 45 } });
      if (pd) {
        const slot = pd.data.readBigUInt64LE(4);
        const hasAuth = pd.data.readUInt8(12) === 1;
        const auth = hasAuth ? new PublicKey(pd.data.subarray(13, 45)).toBase58() : "none (immutable)";
        report("INFO", "programData", `${programData.toBase58()} lastDeploySlot=${slot} upgradeAuthority=${auth}`);
      }
    }
  });

  // 4. mUSDC mint ------------------------------------------------------------
  section("4. mUSDC mint");
  await step("mUSDC mint", async () => {
    const info = await connection.getAccountInfo(usdcMint);
    if (!info) throw new Error("mint account not found on devnet");
    const owner = info.owner;
    const tokenProgram = owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
    report(
      owner.equals(TOKEN_PROGRAM_ID) || owner.equals(TOKEN_2022_PROGRAM_ID) ? "PASS" : "FAIL",
      "mint owner is an SPL token program",
      owner.toBase58(),
    );
    const mint = await getMint(connection, usdcMint, "confirmed", tokenProgram);
    report(mint.decimals === USDC_DECIMALS ? "PASS" : "FAIL", "mint decimals", String(mint.decimals));
    report(
      "INFO",
      "mint state",
      `initialized=${mint.isInitialized} supply(raw)=${mint.supply} mintAuthority=${mint.mintAuthority?.toBase58() ?? "none"} freezeAuthority=${mint.freezeAuthority?.toBase58() ?? "none"}`,
    );
  });

  // 5. Market accounts / layout size ---------------------------------------
  section("5. pm-AMM Market accounts (layout)");
  const packed = idlMarketSize();
  report("INFO", "IDL Market packed size", `${packed} bytes (docs say fetchAllMarkets(${DOCUMENTED_MARKET_SIZE}))`);
  let marketSizes = new Map<number, number>();
  await step("getProgramAccounts (Market discriminator, 8-byte slice)", async () => {
    type Gpa = { pubkey: string; account: { space?: number; data: [string, string] } }[];
    const accs = await rpc<Gpa>(cfg.rpcUrl, "getProgramAccounts", [
      cfg.programId,
      {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: 0, length: 0 },
        filters: [{ memcmp: { offset: 0, bytes: MARKET_DISCRIMINATOR.toString("base64"), encoding: "base64" } }],
      },
    ]);
    const hasSpace = accs.every((a) => typeof a.account.space === "number");
    if (hasSpace) {
      for (const a of accs) marketSizes.set(a.account.space!, (marketSizes.get(a.account.space!) ?? 0) + 1);
    } else {
      // Fallback: count by explicit dataSize filters.
      marketSizes = new Map();
      for (const size of [packed, DOCUMENTED_MARKET_SIZE]) {
        const n = await rpc<unknown[]>(cfg.rpcUrl, "getProgramAccounts", [
          cfg.programId,
          { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: size }] },
        ]);
        marketSizes.set(size, n.length);
      }
    }
    const summary = [...marketSizes.entries()].sort((a, b) => b[0] - a[0]).map(([s, n]) => `${s}B×${n}`).join(", ");
    report("PASS", "Market accounts by size", `${accs.length} total; ${summary}${hasSpace ? "" : " (dataSize fallback)"}`);
    const maxSize = Math.max(...marketSizes.keys());
    report(
      maxSize === DOCUMENTED_MARKET_SIZE ? "PASS" : "WARN",
      "largest Market account size == documented 443",
      `largest=${maxSize}; IDL packed=${packed}; difference=${maxSize - packed} bytes (padding/reserved, not in IDL)`,
    );
  });

  // 6. SDK read path + vendored quote helpers (no tx) ----------------------
  section("6. SDK read-only decode + quoteSwap/minOutput (no tx)");
  await step("PmAmmClient.readOnly + fetchAllMarkets", async () => {
    const client = PmAmmClient.readOnly(connection, programId, usdcMint);
    const size = Math.max(...marketSizes.keys(), DOCUMENTED_MARKET_SIZE);
    const all = await client.fetchAllMarkets(size);
    const now = Math.floor(Date.now() / 1000);
    const mine = all.filter((m) => m.account.collateralMint.equals(usdcMint));
    const active = mine
      .filter((m) => !m.account.resolved && m.account.endTs.toNumber() > now + 60)
      .sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber());
    const resolved = mine.filter((m) => m.account.resolved).length;
    report(
      "PASS",
      `fetchAllMarkets(${size})`,
      `${all.length} decoded; ${mine.length} use devnet mUSDC; active=${active.length} resolved=${resolved} expired-unresolved=${mine.length - active.length - resolved}`,
    );
    if (active.length === 0) {
      report("WARN", "quoteSwap live exercise", "no active mUSDC market on devnet to quote against");
      return;
    }
    const { publicKey, account } = active[0];
    const m = account as MarketAccount;
    const name = Buffer.from(m.name).toString("utf8").replace(/\0+$/, "");
    const st = marketState(m, now);
    report(
      "INFO",
      "sample market",
      `${publicKey.toBase58()} id=${m.marketId.toString()} "${name}" endTs=${m.endTs.toString()} (${st.secondsLeft}s left) authority=${m.authority.toBase58()}`,
    );
    report(
      "INFO",
      "marketState(now)",
      `price(YES)=${st.price.toFixed(4)} x=${st.x.toFixed(0)} y=${st.y.toFixed(0)} lEff=${st.lEff.toFixed(0)} lastAccrualTs=${m.lastAccrualTs.toString()}`,
    );
    const amountIn = 5_000_000; // 5 mUSDC raw
    for (const dir of ["usdcToYes", "usdcToNo"] as const) {
      const q = quoteSwap(m, dir, amountIn, now);
      const expectedFee = Math.floor((amountIn * 200) / 10_000);
      report(
        q.fee === expectedFee ? "PASS" : "WARN",
        `quoteSwap(${dir}, 5_000_000)`,
        `out=${q.out} fee=${q.fee} (2% of input = ${expectedFee}) avgPrice=${q.avgPrice.toFixed(4)} minOutput(1%)=${minOutput(q)} minOutput(50bps)=${minOutput(q, 50)}`,
      );
    }
    try {
      const resolvedMarket = mine.find((x) => x.account.resolved);
      if (resolvedMarket) {
        quoteSwap(resolvedMarket.account, "usdcToYes", amountIn, now);
        report("FAIL", "quoteSwap on resolved market", "did not throw");
      }
    } catch (e) {
      report("PASS", "quoteSwap on resolved market throws", (e as Error).message);
    }
  });

  // 7. Pyth on devnet (push oracle, no API key) ----------------------------
  section("7. Pyth on devnet (sponsored push feeds, shard 0)");
  await step("Pyth programs", async () => {
    const ids = [PYTH_PUSH_ORACLE_PROGRAM_ID, PYTH_RECEIVER_PROGRAM_ID].map((s) => new PublicKey(s));
    const infos = await connection.getMultipleAccountsInfo(ids, { dataSlice: { offset: 0, length: 0 } });
    infos.forEach((info, i) =>
      report(info?.executable ? "PASS" : "FAIL", `program ${i === 0 ? "push-oracle" : "receiver"} on devnet`, `${ids[i].toBase58()} ${info ? `exec=${info.executable}` : "NOT FOUND"}`),
    );
  });
  await step("Pyth push feed accounts", async () => {
    const pushProgram = new PublicKey(PYTH_PUSH_ORACLE_PROGRAM_ID);
    const addrs = FEEDS.map((f) => getPriceFeedAccountForProgram(PYTH_SPONSORED_SHARD_ID, f.feedId, pushProgram));
    const infos = await connection.getMultipleAccountsInfo(addrs);
    const nowS = BigInt(Math.floor(Date.now() / 1000));
    FEEDS.forEach((f, i) => {
      const info = infos[i];
      const where = addrs[i].toBase58();
      report(
        where === f.devnetPriceAccount ? "PASS" : "FAIL",
        `${f.symbol} derived PDA == feeds.ts devnetPriceAccount`,
        where === f.devnetPriceAccount ? where : `derived ${where} != config ${f.devnetPriceAccount}`,
      );
      if (!info) {
        report("FAIL", `${f.symbol} push account`, `${where} NOT FOUND on devnet`);
        return;
      }
      const d = decodePriceUpdateV2(info.data);
      const age = nowS - d.publishTime;
      const ok = d.feedId === f.feedId && d.exponent === f.exponent;
      report(ok ? "PASS" : "FAIL", `${f.symbol} push account`, `${where} owner=${info.owner.toBase58()} feedId match=${d.feedId === f.feedId} exponent=${d.exponent}`);
      report(
        age <= BigInt(f.maxStalenessSeconds) ? "PASS" : "WARN",
        `${f.symbol} freshness`,
        `price=${pythToNumber(d.price, d.exponent)} conf=±${pythToNumber(d.conf, d.exponent)} publishTime=${d.publishTime} (unix s) age=${age}s maxStaleness=${f.maxStalenessSeconds}s verification=${d.verificationLevel} postedSlot=${d.postedSlot}`,
      );
    });
  });
}

main()
  .catch((e) => report("FAIL", "unhandled", errMsg(e)))
  .finally(() => {
    const count = (l: Level) => results.filter((r) => r.level === l).length;
    console.log(`\nSummary: PASS=${count("PASS")} WARN=${count("WARN")} FAIL=${count("FAIL")} INFO=${count("INFO")}`);
    process.exitCode = count("FAIL") > 0 ? 1 : 0;
  });
