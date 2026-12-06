/**
 * ORACLEX server-only secrets & guards.
 *
 * `import "server-only"` makes any Client Component import of this module a
 * BUILD ERROR in Next.js, so the authority key can never reach the browser bundle.
 * (Scripts run under plain Node/tsx cannot import this module — by design.
 * They use the pure parser in ./authority-key.ts directly.)
 *
 * Rules:
 *  - The market authority (resolver) key is read LAZILY, only when a server
 *    action/route actually needs to sign — never at module load.
 *  - Secrets never use the NEXT_PUBLIC_ prefix (Next.js inlines those into client JS).
 *  - Devnet only: the authority is refused unless the network config is devnet.
 *  - Optional ORACLEX_AUTHORITY_PUBKEY pins the expected public key.
 */
import "server-only";

import type { Keypair } from "@solana/web3.js";

import { AUTHORITY_PUBKEY_ENV, AUTHORITY_SECRET_ENV, AuthorityKeyError, parseAuthoritySecretKey } from "./authority-key";
import { CLUSTER, loadNetworkConfig } from "./network";

/** Server-only env var names. Never prefix these with NEXT_PUBLIC_. */
export const SERVER_ENV = {
  AUTHORITY_SECRET_KEY: AUTHORITY_SECRET_ENV,
  AUTHORITY_PUBKEY: AUTHORITY_PUBKEY_ENV,
  PYTH_API_KEY: "PYTH_API_KEY",
} as const;

const SECRET_NAME_PATTERN = /(SECRET|PRIVATE|KEYPAIR|SEED|MNEMONIC|API_KEY|AUTHORITY)/i;

export class SecurityConfigError extends Error {
  constructor(message: string) {
    super(`[security] ${message}`);
    this.name = "SecurityConfigError";
  }
}

/** Fails if any NEXT_PUBLIC_* variable name looks like it carries a secret. */
export function assertNoPublicSecrets(env: NodeJS.ProcessEnv = process.env): void {
  const leaks = Object.keys(env).filter((k) => k.startsWith("NEXT_PUBLIC_") && SECRET_NAME_PATTERN.test(k));
  if (leaks.length > 0) {
    throw new SecurityConfigError(`secret-like variables must not be NEXT_PUBLIC_: ${leaks.join(", ")}`);
  }
}

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new SecurityConfigError("authority access attempted in a browser context");
  }
}

let cachedAuthority: Keypair | null = null;

/** Load the devnet market-authority keypair (server-only, lazy, cached). */
export function getAuthorityKeypair(env: NodeJS.ProcessEnv = process.env): Keypair {
  assertServerRuntime();
  if (cachedAuthority) return cachedAuthority;

  assertNoPublicSecrets(env);
  const net = loadNetworkConfig();
  if (net.cluster !== CLUSTER) {
    throw new SecurityConfigError(`authority is devnet-only; cluster is ${net.cluster}`);
  }
  try {
    cachedAuthority = parseAuthoritySecretKey(env[SERVER_ENV.AUTHORITY_SECRET_KEY], env[SERVER_ENV.AUTHORITY_PUBKEY]);
  } catch (e) {
    throw new SecurityConfigError(e instanceof AuthorityKeyError ? e.message : "authority key could not be loaded");
  }
  return cachedAuthority;
}

/** Public key of the authority, safe to log / return to clients. */
export function getAuthorityPublicKey(): string {
  return getAuthorityKeypair().publicKey.toBase58();
}

/**
 * Pyth API key (server-only). Required for Hermes price updates: as of
 * 2026-12-06 hermes.pyth.network/v2/updates/price/latest returns 401 without one.
 * Returns null when unset so callers can fall back to on-chain push feeds.
 */
export function getPythApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  assertServerRuntime();
  const v = env[SERVER_ENV.PYTH_API_KEY]?.trim();
  return v ? v : null;
}
