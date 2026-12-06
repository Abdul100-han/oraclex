/**
 * Typed swap quotes on top of the vendored pm-AMM helpers.
 *
 * Units (mUSDC and YES/NO outcome tokens all have 6 decimals on devnet):
 *   - `MicroUsdc`   bigint, raw 6-dp collateral units  (5_000_000n = 5 mUSDC)
 *   - `MicroShares` bigint, raw 6-dp YES/NO token units (1_000_000n = 1 share,
 *                   redeemable for 1 mUSDC if it wins)
 *   - `HumanUsdc`   decimal STRING for display / user input ("5.25"); never used in math
 *
 * Fee model (from the program, reproduced by pm-amm-helpers.quoteSwap):
 *   - 2% (SWAP_FEE_BPS = 200) on the USDC leg only, floor-rounded:
 *       buys  (usdc→YES/NO): fee = floor(amountIn × 200 / 10000) is taken off the INPUT
 *       sells (YES/NO→usdc): fee = floor(grossOut × 200 / 10000) is taken off the OUTPUT
 *       YES↔NO: no fee
 *   - minOutput = floor(out × (10000 − slippageBps) / 10000)
 *
 * The helpers compute with float64; we bound inputs to Number.MAX_SAFE_INTEGER
 * and convert at the boundary only.
 */
import { SWAP_FEE_BPS, type MarketAccount, type SwapDirection } from "@pm-amm/sdk";

import { USDC_DECIMALS } from "@/config/network";
import { marketState, minOutput, quoteSwap, type MarketState } from "@/lib/pm-amm/pm-amm-helpers";

declare const unit: unique symbol;
export type MicroUsdc = bigint & { readonly [unit]: "microUSDC" };
export type MicroShares = bigint & { readonly [unit]: "microShares" };
export type HumanUsdc = string & { readonly [unit]: "humanUSDC" };
export type Bps = number;

export const MICRO_PER_USDC = 10n ** BigInt(USDC_DECIMALS);
export const FEE_BPS: Bps = SWAP_FEE_BPS;
export const DEFAULT_SLIPPAGE_BPS: Bps = 100;
export const MAX_SLIPPAGE_BPS: Bps = 5_000;

export const microUsdc = (v: bigint | number): MicroUsdc => {
  const b = BigInt(v);
  if (b < 0n) throw new RangeError("microUsdc must be >= 0");
  return b as MicroUsdc;
};
export const microShares = (v: bigint | number): MicroShares => {
  const b = BigInt(v);
  if (b < 0n) throw new RangeError("microShares must be >= 0");
  return b as MicroShares;
};

/** Exact human → micro conversion. "5" → 5_000_000n, "0.000001" → 1n. Rejects > 6 decimals. */
export function parseHumanUsdc(human: string | number): MicroUsdc {
  const s = typeof human === "number" ? human.toString() : human.trim();
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new RangeError(`invalid USDC amount "${s}"`);
  const frac = m[2] ?? "";
  if (frac.length > USDC_DECIMALS) throw new RangeError(`"${s}" has more than ${USDC_DECIMALS} decimals`);
  return microUsdc(BigInt(m[1]) * MICRO_PER_USDC + BigInt(frac.padEnd(USDC_DECIMALS, "0") || "0"));
}

/** Exact micro → human decimal string (trailing zeros trimmed). */
export function formatMicro(v: MicroUsdc | MicroShares | bigint): HumanUsdc {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const int = abs / MICRO_PER_USDC;
  const frac = (abs % MICRO_PER_USDC).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}` as HumanUsdc;
}

const toSafeNumber = (v: bigint, what: string): number => {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${what} exceeds Number.MAX_SAFE_INTEGER`);
  return Number(v);
};

const USDC_IN: ReadonlySet<SwapDirection> = new Set(["usdcToYes", "usdcToNo"]);
const USDC_OUT: ReadonlySet<SwapDirection> = new Set(["yesToUsdc", "noToUsdc"]);

export interface TypedSwapQuote {
  direction: SwapDirection;
  /** What the user pays: MicroUsdc for buys, MicroShares for sells / YES↔NO. */
  amountIn: bigint;
  /** 2% fee on the USDC leg (0 for YES↔NO). Always in micro-USDC. */
  feeMicroUsdc: MicroUsdc;
  feeBps: Bps;
  /** Where the fee is charged. */
  feeLeg: "input" | "output" | "none";
  /** Amount that actually hits the curve (buys: amountIn − fee). */
  curveInput: bigint;
  /** Expected output, net of fee (MicroShares for buys, MicroUsdc for sells). */
  expectedOut: bigint;
  /** Lower bound passed to send.swap as `minOutputMicro`. */
  minOut: bigint;
  slippageBps: Bps;
  /** expectedOut / amountIn (e.g. shares per mUSDC for a buy). */
  outPerIn: number;
  /** Effective mUSDC paid per share (buys) or received per share (sells); null for YES↔NO. */
  effectivePricePerShare: number | null;
  /** YES probability before / implied marginal price — from marketState at `now`. */
  priceYesBefore: number;
  quotedAt: number;
  market: MarketState;
}

/**
 * Exact quote for `client.send.swap(market, direction, amountIn, minOut)`.
 * Throws if the market is resolved/expired (no swaps possible).
 */
export function quote(
  m: MarketAccount,
  direction: SwapDirection,
  amountIn: MicroUsdc | MicroShares,
  slippageBps: Bps = DEFAULT_SLIPPAGE_BPS,
  now: number = Math.floor(Date.now() / 1000),
): TypedSwapQuote {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SLIPPAGE_BPS) {
    throw new RangeError(`slippageBps must be an integer in [0, ${MAX_SLIPPAGE_BPS}]`);
  }
  if (amountIn <= 0n) throw new RangeError("amountIn must be > 0");
  const amt = toSafeNumber(amountIn, "amountIn");
  const state = marketState(m, now);
  const q = quoteSwap(m, direction, amt, now);

  const feeLeg = USDC_IN.has(direction) ? "input" : USDC_OUT.has(direction) ? "output" : "none";
  const feeMicro = BigInt(q.fee);
  const expectedOut = BigInt(q.out);
  const minOut = BigInt(minOutput(q, slippageBps));
  const curveInput = feeLeg === "input" ? amountIn - feeMicro : amountIn;

  let effectivePricePerShare: number | null = null;
  if (feeLeg === "input" && q.out > 0) effectivePricePerShare = amt / q.out;
  else if (feeLeg === "output" && amt > 0) effectivePricePerShare = q.out / amt;

  return {
    direction,
    amountIn,
    feeMicroUsdc: microUsdc(feeMicro),
    feeBps: FEE_BPS,
    feeLeg,
    curveInput,
    expectedOut,
    minOut,
    slippageBps,
    outPerIn: q.avgPrice,
    effectivePricePerShare,
    priceYesBefore: state.price,
    quotedAt: now,
    market: state,
  };
}

/** Convenience: buy YES/NO with a human mUSDC amount. */
export function quoteBuy(
  m: MarketAccount,
  side: "yes" | "no",
  usdc: MicroUsdc,
  slippageBps: Bps = DEFAULT_SLIPPAGE_BPS,
  now?: number,
): TypedSwapQuote {
  return quote(m, side === "yes" ? "usdcToYes" : "usdcToNo", usdc, slippageBps, now);
}

/** JSON-safe projection (bigints → decimal strings). */
export function serializeQuote(q: TypedSwapQuote) {
  return {
    direction: q.direction,
    amountIn: q.amountIn.toString(),
    feeMicroUsdc: q.feeMicroUsdc.toString(),
    feeBps: q.feeBps,
    feeLeg: q.feeLeg,
    curveInput: q.curveInput.toString(),
    expectedOut: q.expectedOut.toString(),
    minOut: q.minOut.toString(),
    slippageBps: q.slippageBps,
    outPerIn: q.outPerIn,
    effectivePricePerShare: q.effectivePricePerShare,
    priceYesBefore: q.priceYesBefore,
    quotedAt: q.quotedAt,
  };
}
