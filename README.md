# ORACLEX

**Pyth-resolved prediction markets with a public evidence trail, on Solana Devnet.**

> ⚠️ **Solana Devnet only — no real value.** All tokens (mUSDC, devnet SOL) are test assets. Never send mainnet funds to any address shown by this app.

---

## 1. Project Overview

ORACLEX lets anyone trade binary YES/NO markets of the form:

> *“Will Pyth SOL/USD be > $58.94 at 2026-12-09T16:00Z?”*

Each market is a **PREDICT pm-AMM** market on Solana Devnet. Its question is fixed at creation as an immutable, SHA-256-hashed rule set: one Pyth feed, one threshold, one comparator, one target time, plus explicit freshness and confidence limits. After the target time ORACLEX captures the Pyth price account straight from devnet. It validates that evidence with exact integer math, settles the market only if every check passes, and publishes everything: the rules, the raw oracle bytes, every check and the settlement signature.

What a user can do:

- Browse markets with live pm-AMM probabilities, reserves and liquidity, and search or filter them.
- Trade YES/NO with a browser burner wallet. The wallet has a built-in mUSDC faucet and a SOL fee stipend. Quotes are exact SDK quotes with slippage protection.
- Track holdings, claim winnings or redeem YES+NO pairs, and see real on-chain activity.
- Audit any resolution on `/resolution/[id]`: the rule vs. the observation, confidence, timestamps, every validation check, the raw `PriceUpdateV2` bytes and the `resolveMarket` signature.

## 2. Problem Statement

Prediction markets live or die on resolution. In most small or experimental markets the outcome is typed in by an operator, and participants cannot tell:

- which data source was used, and at exactly which instant;
- whether the price was stale, low-confidence, or from the wrong feed;
- whether the rules were changed after trading started;
- whether the outcome that was signed matches the data.

Floating-point price comparisons add their own edge-case errors, for example `58.43 > 58.43` evaluating differently after scaling. When oracle data is missing, many systems quietly resolve anyway.

## 3. Solution

ORACLEX turns resolution into a deterministic, reproducible pipeline:

| Concern | ORACLEX approach |
|---|---|
| Rules drift | Rules are hashed (SHA-256 of canonical JSON) and stored with the market. The registry is append-only, and a hash mismatch blocks evidence recording and settlement as tampering. |
| Wrong data source | Evidence must come from the exact Pyth devnet Receiver account in the rules. The account must be owned by the Pyth Receiver program, have the exact feed ID, and carry the `Full` verification level. |
| Wrong instant / stale data | `publishTime` must fall inside the observation window, must not be in the future (≤ 15 s skew), and must be within the feed's maximum staleness. |
| Noisy price | `conf / price` must be ≤ the market's `maxConfidenceBps`. |
| Float errors | All comparisons use `BigInt` fixed-point integers at exponent −8. |
| Missing data | No valid evidence means no outcome. The market is marked `evidence_rejected` instead of being guessed. |
| Operator choosing a side | The settlement code takes the side only from the engine's verified result. No API accepts a winning side. |
| Opaque outcome | The full evidence record, checks and settlement signature are public via the UI and the API. |

## 4. Architecture

```
                         ┌──────────────────────── Browser (Next.js client) ───────────────────────┐
                         │  Burner wallet (localStorage, never sent)   pm-AMM SDK (quote + sign)  │
                         │  /markets  /markets/[id]  /portfolio  /resolution/[id]  /how-it-works  │
                         └──────┬───────────────────────────┬──────────────────────────┬──────────┘
                    JSON (public data)            signed txs │ (send.swap / claim /    │ public key only
                                │                            │  redeemPair)            │
┌───────────────────────────────▼──────────────┐             │                ┌────────▼──────────────┐
│ Next.js API routes (server)                   │             │                │ PREDICT devnet faucet │
│  /api/markets  /api/markets/[id]              │             │                │ (mUSDC)               │
│  /api/oracle/[feed]  /api/resolution/[id]     │             │                └───────────────────────┘
│  /api/portfolio/[wallet]  /api/transactions/… │             │
│  POST /api/faucet/gas      (0.005 SOL, once)  │             │
│  POST /api/resolution/[id]/verify  (admin)    │             │
│  POST /api/resolution/[id]/settle  (admin)    │             │
└───┬───────────────┬──────────────────┬────────┘             │
    │ registry      │ evidence store   │ RPC (read + authority-signed resolveMarket / gas)
    ▼               ▼                  ▼                      ▼
 data/oraclex-   data/oraclex-   ┌──────────────────── Solana Devnet ────────────────────────┐
 markets.json    resolutions.json│ PREDICT pm-AMM program  GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3G…  │
 (immutable,     (evidence +     │ Pyth Receiver accounts  rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1…   │
  hashed rules)   lifecycle)     │ mUSDC mint              3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPc…   │
                                 └────────────────────────────────────────────────────────────┘

Resolution pipeline:
 Pyth Receiver account ──captureSnapshot──▶ OracleSnapshot (raw bytes, slot, blockTime)
   ──evaluateEvidence (BigInt validator)──▶ EvaluationResult {status, outcome, checks[]}
   ──recordEvidence (hash, lock, persist)──▶ settleMarket (authority signs resolveMarket(outcome))
   ──RPC confirm + re-read market.winningSide──▶ market_claimable
```

### Module responsibilities

| Module | Responsibility |
|---|---|
| `src/config/network.ts` | Devnet-only config (zod). Rejects mainnet RPC URLs, the wrong program ID and the mainnet USDC mint, and checks the devnet genesis hash. Also builds Solscan links. |
| `src/config/feeds.ts` | Verified Pyth feed IDs, devnet Receiver accounts, exponent, per-feed staleness, and fixed-point formatting/parsing. |
| `src/config/security.ts`, `authority-key.ts` | `server-only` loading of the Builder Authority key and API secrets. Asserts no secret is exposed via `NEXT_PUBLIC_*`. |
| `src/lib/predict/client.ts` | Read-only and signing PREDICT clients. A signing client is returned only after the devnet genesis check. |
| `src/lib/predict/quotes.ts` | Branded `MicroUsdc`/`MicroShares` types, `quote`/`quoteBuy` built on `quoteSwap` + `minOutput`, fee and slippage handling. |
| `src/lib/predict/markets.ts` | Registry schema, rules hashing, batched live reads (`getMultipleAccountsInfo`, never `fetchAllMarkets`), market views and integrity checks. |
| `src/lib/predict/create-market.ts` | Creates a market with an exact `endTs` equal to `rules.targetTimestamp`, then re-reads it to verify. |
| `src/lib/oracle/pyth.ts` | Decodes `PriceUpdateV2` and captures on-chain snapshots (raw base64, slot, block time). |
| `src/lib/oracle/validator.ts` | Pure `BigInt` primitives: comparator, confidence in bps, window, staleness, future-time and feed-ID checks. |
| `src/lib/oracle/engine.ts` | `evaluateEvidence`: an ordered list of checks producing a structured result with a rejection reason and the lifecycle stages. |
| `src/lib/predict/settlement.ts` | Persistent lifecycle store, evidence hash, per-market lock, `settleMarket`, which confirms via RPC and re-reads `winningSide` on-chain. |
| `src/lib/wallet/burner.ts` | Browser burner key (localStorage), PREDICT faucet client, balances in a single RPC call. |
| `src/lib/server/*` | API services: TTL cache, rate limits, admin auth (`timingSafeEqual`), gas faucet, portfolio and tx status. |
| `src/lib/client/*`, `src/components/*` | UI: wallet context, polling (paused in hidden tabs), the tx flow that shows "Confirmed" only after RPC confirmation, and the views. |
| `scripts/*` | `recon`, `test:predict`, `test:oracle`, `test:resolution`, `seed:demo`. |

## 5. Tech Stack

| Component | Version |
|---|---|
| Next.js (App Router, Turbopack, Cache Components) | 16.5.0 |
| React / React DOM | 19.3.1 |
| TypeScript | 5.9.3 (target ES2020 for `BigInt` literals) |
| Tailwind CSS | 4.3.3 |
| `@pm-amm/sdk` (PREDICT) | 0.2.0 |
| `@anchor-lang/core` | 1.2.2 |
| `@solana/web3.js` | 1.99.0 (single copy, pinned via pnpm override) |
| `@solana/spl-token` | 0.4.15 |
| `@pythnetwork/pyth-solana-receiver` | 0.17.0 |
| zod | 4.6.7 |
| lucide-react | 1.87.0 |
| bs58 / buffer | 6.0.0 / 6.0.3 |
| tsx (scripts) | 4.23.15 |
| ESLint | 10.16.0 |
| Node.js / pnpm | 24.10.0 / 12.26.0 |

## 6. PREDICT pm-AMM Integration

| Item | Value |
|---|---|
| Program ID | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (same ID as mainnet, so devnet is enforced by genesis hash `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`) |
| Collateral | mUSDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`, **6 decimals** |
| Units | `send.swap` / `send.redeemPair` take **raw micro units** (1 mUSDC = 1,000,000). Market creation and deposits take human units. ORACLEX uses branded `MicroUsdc` / `MicroShares` bigint types to keep the two apart. |
| Fee | **2% (200 bps) on the USDC leg.** It is taken from the input for USDC→YES/NO and from the output for YES/NO→USDC. Half goes to the protocol DAO and half to the market creator. |
| Quoting | `quoteSwap(market, direction, amountIn)` gives the exact expected output and fee. `minOutput(quote, slippageBps)` gives the on-chain `minOutput` guard. The UI re-fetches the market account and re-quotes immediately before signing. |
| Trading | `client.send.swap(market, "usdcToYes" | "usdcToNo", amountInMicro, minOutMicro)`. The SDK creates the outcome token accounts itself. |
| Settlement | `resolveMarket` signed by the market authority (`winningSide` 1 = YES, 2 = NO). Winners call `claimWinnings`; 1 winning token pays 1 mUSDC. |
| Pair redemption | `redeemPair(market, amountMicro)`: min(YES, NO) pairs pay 1 mUSDC each while trading. |
| Market duration | The program enforces ≥ 300 s. ORACLEX sets on-chain `endTs` exactly equal to `rules.targetTimestamp`, so trading stops at the target. |
| Reads | Markets come from the local registry and are read with one batched `getMultipleAccountsInfo`. `fetchAllMarkets` is never called on request paths (public devnet RPC rate limits). |

## 7. Pyth Oracle Integration

ORACLEX reads Pyth **push-oracle price accounts directly from Solana Devnet**. Hermes is not used for resolution: it returned 401 without an API key, and on-chain accounts are independently verifiable.

- **Receiver program (account owner):** `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`
- **Account type:** `PriceUpdateV2` (decoded in `src/lib/oracle/pyth.ts`); exponent −8; `publishTime` in unix seconds.

| Feed | Pyth feed ID | Devnet price account | Max staleness |
|---|---|---|---|
| SOL/USD | `ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` | 120 s |
| BTC/USD | `e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43` | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` | 120 s |
| ETH/USD | `ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace` | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` | 7200 s (slow devnet cadence) |

**Validation (all `BigInt`, no floats).** These are checked in order, and the first failure becomes the `rejectionReason`:

1. Not a duplicate, and evidence is present.
2. Feed and account match the rules.
3. Account owner is the Pyth Receiver.
4. The data decodes as `PriceUpdateV2`.
5. Verification level is `Full`.
6. Feed ID matches exactly (byte-wise).
7. Exponent matches the rules.
8. Price is greater than 0.
9. `publishTime` is not in the future (≤ 15 s clock skew).
10. `publishTime` is inside the observation window `[target − preWindow, target + observationWindow]`.
11. Age at capture is within the feed's maximum staleness.
12. Confidence holds: `conf × 10 000 ≤ maxConfidenceBps × price`.
13. Outcome: `price ⋚ threshold` using the rule's comparator (`gt`, `gte`, `lt`, `lte`), compared as scaled integers.

The engine is covered by `pnpm test:oracle` (45 tests, 187 assertions), which includes a decoder round-trip on real captured devnet bytes.

## 8. Market & Evidence Lifecycle

### 10-step lifecycle

1. **Rules authored:** feed, threshold (scaled to −8), comparator, target time, observation window, staleness, confidence.
2. **Rules hashed:** SHA-256 of canonical JSON, stored as `rulesHash` and re-verified before evidence is recorded and again before settlement.
3. **Market created on PREDICT:** on-chain `endTs == targetTimestamp`, mUSDC collateral, seeded liquidity. The entry is appended to the registry, which is immutable.
4. **Trading:** users buy YES/NO through the pm-AMM curve until `endTs`.
5. **Evidence capture:** the Pyth Receiver account is captured on-chain (raw bytes, slot, block time) during the observation window.
6. **Integrity checks:** owner, account, feed ID, verification level, exponent, positive price.
7. **Timing checks:** not in the future, inside the window, within the staleness limit.
8. **Confidence and outcome:** the confidence bound, then the exact integer comparison against the threshold.
9. **Settlement:** after expiry, the authority signs `resolveMarket(engine outcome)`. The tx is confirmed via RPC and the on-chain `resolved` / `winningSide` values are re-read and compared.
10. **Claim:** winners call `claimWinnings` (1 token pays 1 mUSDC). The full evidence trail stays public.

### Explicit lifecycle states (never collapsed)

| State | Meaning |
|---|---|
| `pending_evidence` | No valid evidence yet; the window has not passed. |
| `evidence_rejected` | The window has passed without valid evidence, or captured evidence failed a check. **The market is not settled.** |
| `oracle_evidence_verified` | Valid evidence was recorded with an evidence hash, and the outcome is fixed. |
| `settlement_submitted` | `resolveMarket` was signed and sent; the signature is persisted before confirmation. |
| `settlement_confirmed` | RPC reports the tx as confirmed or finalized. |
| `market_claimable` | The on-chain market reads `resolved = true` with the matching `winningSide`. |

Market trading status is tracked separately: `trading`, `awaiting_resolution` and `resolved` come from the on-chain account; `missing` means the account was not found.

## 9. How to Run Locally

```bash
git clone https://github.com/Abdul100-han/oraclex.git && cd oraclex
pnpm install
cp .env.example .env.local        # fill in server-only values (see §10)

pnpm typecheck && pnpm lint        # next typegen + tsc, eslint
pnpm test:oracle                   # offline engine tests (no network)
pnpm recon                         # read-only devnet verification (program, mint, feeds, genesis)

pnpm dev                           # http://localhost:3000
# or production:
pnpm build && pnpm start
```

Other scripts (devnet, signed by the Builder Authority in `.env.local`):

| Script | What it does |
|---|---|
| `pnpm test:predict` | End-to-end: creates markets, funds a burner, and runs a quoted `usdcToYes` swap. |
| `pnpm test:resolution` | Evidence → verification → `resolveMarket` on a registry market (`--fresh-market` for a 5-min market). |
| `pnpm seed:demo` | Creates one SOL/USD market at the current Pyth price, expiring at the next whole hour + 24 h. |

**WSL2 note.** On some WSL2 setups Node's IPv6/happy-eyeballs resolution makes `fetch`, `pnpm` and the RPC calls time out (`ETIMEDOUT`) while `curl` works. Use:

```bash
export NODE_OPTIONS="--dns-result-order=ipv4first --no-network-family-autoselection"
```

The scripts already set `dns.setDefaultResultOrder("ipv4first")` and `net.setDefaultAutoSelectFamily(false)` themselves.

## 10. Environment Variables

These match `.env.example`. **`NEXT_PUBLIC_*` values are inlined into the browser bundle, so never put secrets there.**

| Variable | Scope | Required | Value / notes |
|---|---|---|---|
| `NEXT_PUBLIC_SOLANA_CLUSTER` | public | yes | `devnet` (anything else is rejected) |
| `NEXT_PUBLIC_SOLANA_RPC_URL` | public | yes | `https://api.devnet.solana.com` or a private **devnet** RPC. Mainnet URLs are rejected. |
| `NEXT_PUBLIC_PREDICT_PROGRAM_ID` | public | yes | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` |
| `NEXT_PUBLIC_USDC_MINT` | public | yes | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` |
| `ORACLEX_AUTHORITY_SECRET_KEY` | server | for gas faucet / settle / scripts | Devnet-only keypair as a JSON byte array (`solana-keygen` format) |
| `ORACLEX_AUTHORITY_PUBKEY` | server | recommended | Expected authority pubkey; a mismatch is a hard error |
| `ADMIN_API_SECRET` | server | for settle (and verify when set) | ≥ 24 chars, sent as the `x-admin-secret` header (`openssl rand -hex 32`) |
| `PYTH_API_KEY` | server | optional | Hermes key. Not needed: resolution reads on-chain accounts. |

## 11. Devnet Deployment (Vercel)

1. Push the repo to GitHub and import it in Vercel. The framework preset is **Next.js**, and Vercel detects pnpm from `pnpm-lock.yaml`.
2. Build command `pnpm build`; output is the default. Node.js 24.x is recommended (22.x minimum).
3. Add the environment variables below (Production and Preview), then deploy.
4. After deploying, check:
   - `GET /api/health` returns `"cluster":"devnet","genesisVerified":true`;
   - `/markets` lists the registry markets;
   - `/resolution/133486514337378` shows `market_claimable`.

**Env checklist to paste into Vercel:**

```
NEXT_PUBLIC_SOLANA_CLUSTER=devnet
NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com
NEXT_PUBLIC_PREDICT_PROGRAM_ID=GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y
NEXT_PUBLIC_USDC_MINT=3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
ORACLEX_AUTHORITY_SECRET_KEY=<devnet-only JSON byte array — mark Sensitive>
ORACLEX_AUTHORITY_PUBKEY=2Z9A7erxBNcFPCRBv3LheYpPnfU6y3bDnfiaeUujY2Kc
ADMIN_API_SECRET=<openssl rand -hex 32 — mark Sensitive>
# PYTH_API_KEY=   (optional)
```

**Filesystem note.** The registry and evidence store (`data/*.json`) ship read-only with every API function through `outputFileTracingIncludes`. Vercel functions cannot persist writes. Because of that, the **SOL gas stipend** (`/api/faucet/gas`) and the **admin `verify` / `settle` endpoints** need a writable, persistent host. Run them locally or from a long-running Node server (`pnpm build && pnpm start`), commit the updated `data/oraclex-resolutions.json`, and redeploy. On Vercel the gas faucet fails *before* sending any SOL, because its "reserved" grant record cannot be written. The mUSDC faucet, quoting, trading, claims, portfolio and the evidence explorer all work on Vercel: they are client-signed or read-only.

## 12. Security Considerations

- **Devnet isolation.**
  - Config is validated before any `Connection` exists: mainnet RPC hosts, a wrong program ID and the mainnet USDC mint (`EPjF…Dt1v`) are rejected.
  - Signing clients and the faucet calls first prove the RPC's genesis hash equals devnet's. This matters because the PREDICT program ID is the same on mainnet.
- **Key isolation.**
  - The Builder Authority key is read only in `server-only` modules, is never logged, and is never exposed via `NEXT_PUBLIC_*`.
  - `.env*` (except `.env.example`), `.keys/` and `*keypair*.json` are git-ignored.
  - The production client bundle was scanned for both secrets (0 matches).
  - The browser burner key stays in localStorage. Only its **public key** leaves the device, sent to the faucets and the portfolio API.
- **No client-chosen outcomes.** No API accepts a winning side. `settle` uses only the engine's persisted, hash-checked evidence result, needs `x-admin-secret` (compared with `timingSafeEqual`), and refuses to run before the market's `endTs`.
- **`BigInt` arithmetic.**
  - Prices, thresholds, confidence and token amounts are integers end to end. Comparisons never go through floats.
  - The branded unit types stop human-vs-micro mix-ups at compile time.
- **Rate limiting.**
  - `/api/portfolio` allows 20 req/min/IP and `/api/transactions` 60 req/min/IP. Both return `429` with `retry-after`.
  - The gas faucet allows 3 requests per 10 min per IP, and has a global hourly cap and an authority reserve floor (0.05 SOL).
  - A 10 s server cache with in-flight de-duplication protects the public RPC, and client polling pauses in hidden tabs.
- **Idempotency.**
  - The gas stipend is granted once per pubkey: a "reserved" record is written before sending.
  - Evidence is never re-recorded once verified or settled.
  - Settlement holds a per-market in-process lock, persists the signature before confirmation, and on retry confirms the existing signature instead of sending a second `resolveMarket`.
  - Registry entries are append-only.
- **Input validation.** All route params and bodies are validated with zod or regex: base58 pubkeys, 64-byte signatures, numeric IDs, and a strict `{pubkey}` faucet body.
- **UI honesty.**
  - "Confirmed" appears only after the devnet RPC reports `confirmed`/`finalized` for the signature.
  - No PnL or average entry price is shown, since ORACLEX does not track cost basis.
  - "Mark value" is labelled as a model value.

## 13. Limitations & Trust Disclosures

- **Resolution is authority-controlled.** PREDICT binary markets are resolved by a `resolveMarket` instruction signed by the market's **authority, the ORACLEX Builder Authority `2Z9A7erxBNcFPCRBv3LheYpPnfU6y3bDnfiaeUujY2Kc`**, after expiry.
  - The PREDICT program does **not** verify Pyth data on-chain.
  - ORACLEX constrains what that key signs and publishes the evidence so anyone can recompute the outcome. A compromised key or a dishonest operator could still sign a different outcome, but it would be publicly detectable against the evidence.
- **Evidence must be captured live.** Pyth push accounts are overwritten on every update, so in-window evidence has to be captured during or shortly after the window. Market `246744782914617` missed its window and is correctly left `evidence_rejected` (unsettled).
- **Devnet ETH/USD cadence.** The ETH/USD devnet push feed updates slowly or pauses; it has been observed hours stale. That is why its staleness limit is 7200 s, and ETH markets may end in `evidence_rejected`.
- **JSON registry persistence.**
  - Markets and evidence live in `data/oraclex-markets.json` and `data/oraclex-resolutions.json`, not a database.
  - Locks are in-process, so a single resolver instance is assumed.
  - On serverless hosts these files are read-only (see §11).
- **Public devnet RPC.** It is rate-limited (429s are possible), and a private devnet RPC is recommended for demos.
- **Funding.** The PREDICT faucet currently gives mUSDC but 0 SOL, and the devnet airdrop is often unavailable. That is why the one-time 0.005 SOL stipend exists.
- **Burner wallet.** The key sits in plain localStorage. It is suitable for devnet test tokens only; export the key to keep it.

## 14. Screenshots

> Add deployment screenshots here.

| View | Screenshot |
|---|---|
| Markets explorer (`/markets`) | _todo_ |
| Market detail + trade panel (`/markets/[id]`) | _todo_ |
| Portfolio (`/portfolio`) | _todo_ |
| Resolution evidence explorer (`/resolution/133486514337378`) | _todo_ |
| How it works (`/how-it-works`) | _todo_ |

## 15. Demo URL

**Live demo:** _https://&lt;your-project&gt;.vercel.app_ (to be added after deployment)

Suggested walkthrough:

1. Open `/markets/254594681018690` (SOL/USD, open for trading until 2026-12-09 16:00 UTC).
2. Click **Get test mUSDC**, then **Get 0.005 SOL fees** (on a persistent host).
3. Buy YES or NO, then open the Solscan link once it shows as confirmed.
4. Audit a settled market at `/resolution/133486514337378`.

## 16. Verified Devnet Transaction Examples

All signatures below were re-checked with `getSignatureStatuses` (`searchTransactionHistory: true`) on 2026-12-08. Each one is **finalized with `err: null`**.

| # | Action | Signature | Slot |
|---|---|---|---|
| 1 | PREDICT faucet → Builder Authority (1000 mUSDC) | [`2x3kogcx…6RHr`](https://solscan.io/tx/2x3kogcx8g5dyq4Y4GMBfFfSHFEgACRWTYNSR7HvSpJSvag2qdjz4QsQGA7bPbZZsnm7QUTf1eohCp4XmEvk6RHr?cluster=devnet) | 529928380 |
| 2 | `createMarket` SOL/USD `246744782914617` | [`3PjjCtca…MkK7`](https://solscan.io/tx/3PjjCtca6ft1fprTECWo4TZnZzgqLdZQF9FXgZ68pDooSYP9QcKHhsc58aeeEX8CMWmmDyUayYCcr3rrV27VMkK7?cluster=devnet) | 529993872 |
| 3 | `createMarket` BTC/USD `158585846922839` | [`2KQ6XzGR…aknu`](https://solscan.io/tx/2KQ6XzGRVSju5GSv5mJXqD1NkoPQWSrWU8N88E1VSTZnHhxCFtkdnDiXfDA2eBPoZRM1E2s7unhbD2JstZYAaknu?cluster=devnet) | 529993887 |
| 4 | PREDICT faucet → user burner (1000 mUSDC) | [`3b26m5j1…8rQo`](https://solscan.io/tx/3b26m5j1WW27ZHvzUFDemirtckXrGdjj5hqYrz24SBaDTkDmorzLU6PMAPQ4eodpRxiSgNtn3vyszYSMdQbB8rQo?cluster=devnet) | 529993903 |
| 5 | SOL fee top-up → user burner (authority) | [`2W2ZVBZA…RW5W`](https://solscan.io/tx/2W2ZVBZAsnaUTGKUpSX79t28jf9y2FvT3hrkgqZ6QA8nQox7xief6iy7Zzc1zRGBBh5ScX5pWLT5KQyyHFQRW5W?cluster=devnet) | 529993922 |
| 6 | `send.swap` **usdcToYes** 5 mUSDC on BTC `158585846922839` | [`RKHaTX7U…UChv`](https://solscan.io/tx/RKHaTX7UjuSZtRcQpBJgMtw2PfWgjgBXg6wsj7vHVVV76dQHcKmtwKcRBE1bAciKDC8G9jErL2gJQHtztUFUChv?cluster=devnet) | 529993950 |
| 7 | `createMarket` SOL/USD `133486514337378` (5-min resolution test) | [`3Aw2q6cE…mHFH`](https://solscan.io/tx/3Aw2q6cEBhQSr9Ttf7M5cyDFuEUAgUanu4nwQAf9VercssN5UfitSzZq7CNUq52C5LSs9rX1RMAfu6ajjJ6emHFH?cluster=devnet) | 529995335 |
| 8 | `createMarket` BTC/USD `171036390941564` | [`vQFSmPZE…KwAs`](https://solscan.io/tx/vQFSmPZEGQzNm5ZdCx4CAeLZWxnvuhdGbU2omMLNu6AEg73w7xNkd8fzUjY6xfS2FyrdT6tfs1Y8JiSV8wFKwAs?cluster=devnet) | 529995352 |
| 9 | **`resolveMarket` YES** on `133486514337378` (Pyth SOL/USD $58.89000100 > $58.52, verified evidence) | [`3bP76GDV…RBvP`](https://solscan.io/tx/3bP76GDV82NmUapntsfLg39VTcvbj3kYaE1qtviN6BCQ5Cu28ZeHus7t7QMuTTgUPTQ9JZApU7iEc6YzrJpBRBvP?cluster=devnet) | 529999209 |
| 10 | Gas faucet `/api/faucet/gas` → fresh burner (0.005 SOL) | [`3Hi5aFiz…iQN1`](https://solscan.io/tx/3Hi5aFizmfm8vb5swJeTSN5g6vqmW13Kfnp28QM2JX9yAWidej8uFa9vLF3oaFtCF3HdkXTYQ3ZnhfmuG2KjiQN1?cluster=devnet) | 529999742 |
| 11 | Phase 4: 0.4 devnet SOL top-up → Builder Authority | [`bXjtqHvm…YToe`](https://solscan.io/tx/bXjtqHvmXw5NiLocw1k2RcP6V6w65kaA4QXL9ENzRhEki9S72nqnWJYSAeUkaiHC9y1DHFZw2iBhaeUyrs8YToe?cluster=devnet) | 530868988 |
| 12 | Phase 4: `createMarket` **demo SOL/USD `254594681018690`** | [`5A13supp…yYCQ`](https://solscan.io/tx/5A13suppX2uo9zUv4TgdyRHW5ubJh1r5sUjx5nwY4nqJWqpK6FFJvHz4HP7bTQz6qS75QoJXxw4SUmG9gwT2yYCQ?cluster=devnet) | 530869247 |

### Demo market (Phase 4)

| Field | Value |
|---|---|
| Market ID | `254594681018690` |
| Market PDA | [`ByaFbcdPVLcrUPA9D34ovn8uSfV3W7UvrdqqcaEPQyqN`](https://solscan.io/account/ByaFbcdPVLcrUPA9D34ovn8uSfV3W7UvrdqqcaEPQyqN?cluster=devnet) |
| Question | Will Pyth SOL/USD be > $58.94 at 2026-12-09T16:00Z? |
| Reference price at creation | $58.94334896 ± $0.02665104 (Pyth devnet, 25 s old, slot 530869231) |
| Threshold | `5894000000` (exp −8), comparator `gt` |
| Target / on-chain `endTs` | `1796832000` = 2026-12-09 16:00:00 UTC |
| Observation window | +120 s, max staleness 120 s, max confidence 100 bps |
| YES / NO mints | `Hj5mMKLwcnvrLmvuhPawToxCMH1udExTuzKZLuh4HMPu` / `2MLohzZTxHNcZMRLxELh4PyvvWgPxaYxyh5fWooxwXDo` |
| Seed liquidity | 50 mUSDC at a 50% initial price |
| Rules hash | `2e7263836db11fdbab23b6d23f872bc4c997c84bdec1f9d93e9724fe5736cb33` |

---

*ORACLEX is a hackathon project on Solana Devnet. Nothing here is financial advice, and no token has real value.*
