/**
 * ORACLEX network configuration — DEVNET ONLY.
 *
 * Isomorphic (safe for client + server + scripts). Contains no secrets.
 *
 * Sources (verified 2026-12-06):
 *   - https://predict-pm-amm.dev/hackathon.md  §1 "Devnet constants"
 *   - https://predict-pm-amm.dev/llms.txt      "Deployments"
 *   - @pm-amm/sdk@0.2.0 bundled IDL `address` == PREDICT_PROGRAM_ID
 *
 * ⚠️ The pm-AMM program ID is IDENTICAL on mainnet-beta (with real USDC). The
 * only thing keeping us on devnet is the RPC endpoint + collateral mint, so both
 * are enforced here and re-checked on-chain (genesis hash) by scripts/recon-verify.ts.
 */
import { z } from "zod";

export const CLUSTER = "devnet" as const;
export type Cluster = typeof CLUSTER;

/** Default public devnet RPC (rate-limited: poll ≥ 15 s, batch reads). */
export const DEFAULT_DEVNET_RPC_URL = "https://api.devnet.solana.com";

/** Genesis hashes used to prove which cluster an RPC actually serves. */
export const GENESIS_HASH = {
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
} as const;

/** PREDICT / pm-AMM program (same ID on devnet AND mainnet — see header). */
export const PREDICT_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";

/** Devnet mock USDC (mUSDC) collateral mint. */
export const DEVNET_USDC_MINT = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const USDC_DECIMALS = 6;

/** Mainnet USDC — listed ONLY so we can refuse it. Never use it as collateral. */
export const FORBIDDEN_MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** pm-AMM devnet faucet (1,000 mUSDC, 1 claim / wallet / hour). */
export const PREDICT_FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
export const PREDICT_REFERENCE_APP_URL = "https://pm-amm-devnet.vercel.app";

/**
 * Hostname fragments that indicate a non-devnet RPC. Heuristic only — the
 * authoritative check is the genesis hash (see assertDevnetGenesis).
 */
const NON_DEVNET_HOST_MARKERS = ["mainnet", "testnet"] as const;

export class DevnetOnlyError extends Error {
  constructor(message: string) {
    super(`[devnet-only] ${message}`);
    this.name = "DevnetOnlyError";
  }
}

/** Throws unless `url` is an http(s) URL that does not look like mainnet/testnet. */
export function assertDevnetRpcUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DevnetOnlyError(`RPC URL is not a valid URL: ${JSON.stringify(url)}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new DevnetOnlyError(`RPC URL must be http(s), got ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  const marker = NON_DEVNET_HOST_MARKERS.find((m) => host.includes(m));
  if (marker) {
    throw new DevnetOnlyError(`RPC host "${host}" looks like ${marker}; ORACLEX is devnet-only`);
  }
  return url;
}

/** Throws unless the mint is the devnet mUSDC mint. */
export function assertDevnetCollateralMint(mint: string): string {
  if (mint === FORBIDDEN_MAINNET_USDC_MINT) {
    throw new DevnetOnlyError("mainnet USDC mint is forbidden");
  }
  if (mint !== DEVNET_USDC_MINT) {
    throw new DevnetOnlyError(`collateral mint must be devnet mUSDC ${DEVNET_USDC_MINT}, got ${mint}`);
  }
  return mint;
}

/** Throws unless the genesis hash returned by an RPC is devnet's. */
export function assertDevnetGenesis(genesisHash: string): void {
  if (genesisHash !== GENESIS_HASH.devnet) {
    const which =
      (Object.entries(GENESIS_HASH).find(([, h]) => h === genesisHash)?.[0] as string | undefined) ??
      "unknown cluster";
    throw new DevnetOnlyError(`RPC genesis hash ${genesisHash} is ${which}, expected devnet`);
  }
}

/**
 * Public (client-exposed) env. Only NEXT_PUBLIC_* values belong here; they are
 * inlined into the browser bundle by Next.js, so they must never hold secrets.
 * NOTE: Next.js only inlines NEXT_PUBLIC_* when accessed as literal
 * `process.env.NEXT_PUBLIC_X` — keep these references literal.
 */
const PublicEnvSchema = z.object({
  NEXT_PUBLIC_SOLANA_CLUSTER: z.literal(CLUSTER).default(CLUSTER),
  NEXT_PUBLIC_SOLANA_RPC_URL: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_DEVNET_RPC_URL)
    .transform((u) => assertDevnetRpcUrl(u)),
  NEXT_PUBLIC_PREDICT_PROGRAM_ID: z.literal(PREDICT_PROGRAM_ID).default(PREDICT_PROGRAM_ID),
  NEXT_PUBLIC_USDC_MINT: z
    .string()
    .default(DEVNET_USDC_MINT)
    .transform((m) => assertDevnetCollateralMint(m)),
});

export type NetworkConfig = {
  cluster: Cluster;
  rpcUrl: string;
  programId: string;
  usdcMint: string;
  usdcDecimals: typeof USDC_DECIMALS;
};

const emptyToUndefined = (v: string | undefined) => (v === undefined || v.trim() === "" ? undefined : v);

/** Validated, frozen network config. Throws DevnetOnlyError / ZodError on misconfiguration. */
export function loadNetworkConfig(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_SOLANA_CLUSTER: process.env.NEXT_PUBLIC_SOLANA_CLUSTER,
    NEXT_PUBLIC_SOLANA_RPC_URL: process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    NEXT_PUBLIC_PREDICT_PROGRAM_ID: process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID,
    NEXT_PUBLIC_USDC_MINT: process.env.NEXT_PUBLIC_USDC_MINT,
  },
): Readonly<NetworkConfig> {
  const parsed = PublicEnvSchema.parse({
    NEXT_PUBLIC_SOLANA_CLUSTER: emptyToUndefined(env.NEXT_PUBLIC_SOLANA_CLUSTER),
    NEXT_PUBLIC_SOLANA_RPC_URL: emptyToUndefined(env.NEXT_PUBLIC_SOLANA_RPC_URL),
    NEXT_PUBLIC_PREDICT_PROGRAM_ID: emptyToUndefined(env.NEXT_PUBLIC_PREDICT_PROGRAM_ID),
    NEXT_PUBLIC_USDC_MINT: emptyToUndefined(env.NEXT_PUBLIC_USDC_MINT),
  });
  return Object.freeze({
    cluster: parsed.NEXT_PUBLIC_SOLANA_CLUSTER,
    rpcUrl: parsed.NEXT_PUBLIC_SOLANA_RPC_URL,
    programId: parsed.NEXT_PUBLIC_PREDICT_PROGRAM_ID,
    usdcMint: parsed.NEXT_PUBLIC_USDC_MINT,
    usdcDecimals: USDC_DECIMALS,
  });
}

export const solscanAccount = (address: string) => `https://solscan.io/account/${address}?cluster=${CLUSTER}`;
export const solscanTx = (signature: string) => `https://solscan.io/tx/${signature}?cluster=${CLUSTER}`;
