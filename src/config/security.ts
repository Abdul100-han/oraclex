/**
 * ORACLEX server-only secrets & guards.
 *
 * `import "server-only"` makes any Client Component import of this module a
 * BUILD ERROR in Next.js, so the authority key can never reach the browser bundle.
 * (Do not import this from scripts run under plain Node/tsx: the guard package
 * throws outside the `react-server` condition by design. scripts/recon-verify.ts
 * needs no secret and does not import it.)
 *
 * Rules:
 *  - The market authority (resolver) key is read LAZILY, only when a server
 *    action/route actually needs to sign — never at module load.
 *  - Secrets never use the NEXT_PUBLIC_ prefix (Next.js inlines those into client JS).
 *  - Devnet only: the authority is refused unless the network config is devnet.
 *  - Optional ORACLEX_AUTHORITY_PUBKEY pins the expected public key so a wrong
 *    key file fails loudly instead of resolving markets it doesn't own.
 */
import "server-only";

import { Keypair } from "@solana/web3.js";
import { z } from "zod";

import { CLUSTER, loadNetworkConfig } from "./network";

/** Server-only env var names. Never prefix these with NEXT_PUBLIC_. */
export const SERVER_ENV = {
  AUTHORITY_SECRET_KEY: "ORACLEX_AUTHORITY_SECRET_KEY",
  AUTHORITY_PUBKEY: "ORACLEX_AUTHORITY_PUBKEY",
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

/** Accepts the `solana-keygen` JSON format: an array of 64 byte values. */
const SecretKeySchema = z
  .string()
  .trim()
  .min(1, `${SERVER_ENV.AUTHORITY_SECRET_KEY} is not set`)
  .transform((raw, ctx) => {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a JSON byte array (solana-keygen format)" });
      return z.NEVER;
    }
  })
  .pipe(z.array(z.number().int().min(0).max(255)).length(64, "secret key must be exactly 64 bytes"));

let cachedAuthority: Keypair | null = null;

/**
 * Load the devnet market-authority keypair (server-only, lazy, cached).
 * Throws SecurityConfigError with a message that never includes key material.
 */
export function getAuthorityKeypair(env: NodeJS.ProcessEnv = process.env): Keypair {
  assertServerRuntime();
  if (cachedAuthority) return cachedAuthority;

  assertNoPublicSecrets(env);
  const net = loadNetworkConfig();
  if (net.cluster !== CLUSTER) {
    throw new SecurityConfigError(`authority is devnet-only; cluster is ${net.cluster}`);
  }

  const parsed = SecretKeySchema.safeParse(env[SERVER_ENV.AUTHORITY_SECRET_KEY] ?? "");
  if (!parsed.success) {
    // Report only the issue messages: never echo the input.
    throw new SecurityConfigError(
      `${SERVER_ENV.AUTHORITY_SECRET_KEY} invalid: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  let kp: Keypair;
  try {
    kp = Keypair.fromSecretKey(Uint8Array.from(parsed.data));
  } catch {
    throw new SecurityConfigError(`${SERVER_ENV.AUTHORITY_SECRET_KEY} is not a valid ed25519 secret key`);
  }

  const expected = env[SERVER_ENV.AUTHORITY_PUBKEY]?.trim();
  if (expected && kp.publicKey.toBase58() !== expected) {
    throw new SecurityConfigError(
      `authority key does not match ${SERVER_ENV.AUTHORITY_PUBKEY} (got ${kp.publicKey.toBase58()})`,
    );
  }

  cachedAuthority = kp;
  return kp;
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
