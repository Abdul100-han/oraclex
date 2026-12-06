/**
 * Pure parser for the devnet Builder Authority secret key.
 *
 * Reads NO environment and holds NO state: callers pass the raw string.
 * Used by `src/config/security.ts` (server-only, Next.js) and by scripts
 * (plain Node, where the `server-only` guard cannot be imported).
 * Error messages never include key material.
 */
import { Keypair } from "@solana/web3.js";
import { z } from "zod";

export const AUTHORITY_SECRET_ENV = "ORACLEX_AUTHORITY_SECRET_KEY";
export const AUTHORITY_PUBKEY_ENV = "ORACLEX_AUTHORITY_PUBKEY";

/** `solana-keygen` JSON format: an array of 64 byte values. */
const SecretKeySchema = z
  .string()
  .trim()
  .min(1, `${AUTHORITY_SECRET_ENV} is not set`)
  .transform((raw, ctx) => {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a JSON byte array (solana-keygen format)" });
      return z.NEVER;
    }
  })
  .pipe(z.array(z.number().int().min(0).max(255)).length(64, "secret key must be exactly 64 bytes"));

export class AuthorityKeyError extends Error {
  constructor(message: string) {
    super(`[authority] ${message}`);
    this.name = "AuthorityKeyError";
  }
}

/** Parse + validate; optionally pin the expected base58 public key. */
export function parseAuthoritySecretKey(raw: string | undefined, expectedPubkey?: string): Keypair {
  const parsed = SecretKeySchema.safeParse(raw ?? "");
  if (!parsed.success) {
    throw new AuthorityKeyError(`${AUTHORITY_SECRET_ENV} invalid: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  let kp: Keypair;
  try {
    kp = Keypair.fromSecretKey(Uint8Array.from(parsed.data));
  } catch {
    throw new AuthorityKeyError(`${AUTHORITY_SECRET_ENV} is not a valid ed25519 secret key`);
  }
  const expected = expectedPubkey?.trim();
  if (expected && kp.publicKey.toBase58() !== expected) {
    throw new AuthorityKeyError(`key does not match ${AUTHORITY_PUBKEY_ENV} (got ${kp.publicKey.toBase58()})`);
  }
  return kp;
}

/** Serialize to the same JSON byte-array format (for writing .env.local). */
export function serializeAuthoritySecretKey(kp: Keypair): string {
  return JSON.stringify(Array.from(kp.secretKey));
}
