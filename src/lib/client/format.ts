import { formatScaledPrice } from "@/config/feeds";

export const CMP_SYMBOL: Record<string, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤" };
export const CMP_WORD: Record<string, string> = { gt: "above", gte: "at or above", lt: "below", lte: "at or below" };

export function shortAddr(a: string, n = 4): string {
  return a.length <= n * 2 + 1 ? a : `${a.slice(0, n)}…${a.slice(-n)}`;
}

export function pct(p: number | null | undefined, digits = 1): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return "—";
  return `${(p * 100).toFixed(digits)}%`;
}

/** Exact decimal of a 6-dp micro amount string, grouped, trimmed to `maxDp`. */
export function micro(v: string | bigint | null | undefined, maxDp = 2): string {
  if (v === null || v === undefined) return "—";
  const b = typeof v === "bigint" ? v : BigInt(v);
  const neg = b < 0n;
  const abs = neg ? -b : b;
  const int = (abs / 1_000_000n).toLocaleString("en-US");
  let frac = (abs % 1_000_000n).toString().padStart(6, "0").slice(0, maxDp).replace(/0+$/, "");
  if (maxDp === 0) frac = "";
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

export function usd(scaled: string | bigint, exponent = -8, dp = 2): string {
  const s = formatScaledPrice(BigInt(scaled), exponent);
  const [i, f = ""] = s.split(".");
  const grouped = Number(i).toLocaleString("en-US");
  const frac = dp > 0 ? `.${f.padEnd(dp, "0").slice(0, Math.max(dp, f.replace(/0+$/, "").length))}` : "";
  return `$${grouped}${frac}`;
}

export function utc(ts: number): string {
  return `${new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

export function relative(seconds: number): string {
  const s = Math.abs(seconds);
  const sign = seconds >= 0 ? "in " : "";
  const suffix = seconds >= 0 ? "" : " ago";
  if (s < 60) return `${sign}${s}s${suffix}`;
  if (s < 3600) return `${sign}${Math.floor(s / 60)}m ${s % 60}s${suffix}`;
  if (s < 86_400) return `${sign}${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m${suffix}`;
  return `${sign}${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h${suffix}`;
}

export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const solscanAccount = (a: string) => `https://solscan.io/account/${a}?cluster=devnet`;
