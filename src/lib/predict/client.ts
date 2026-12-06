/**
 * PREDICT (pm-AMM) client factory — DEVNET ONLY.
 *
 * Invariants enforced here (all other modules must obtain connections/clients
 * through this file):
 *   1. `loadNetworkConfig()` validates RPC URL / program id / mUSDC mint BEFORE
 *      any Connection is constructed.
 *   2. A SIGNING client is only returned after the RPC's genesis hash has been
 *      proven to be devnet's (the pm-AMM program id is identical on mainnet).
 *
 * Isomorphic: no secrets, no `server-only`. Signing keypairs are passed in by
 * the caller (browser burner, or a server/script authority).
 */
import { AnchorProvider } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { type Commitment, Connection, type Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

import { assertDevnetGenesis, loadNetworkConfig, type NetworkConfig } from "@/config/network";

export const DEFAULT_COMMITMENT: Commitment = "confirmed";

export interface DevnetContext {
  config: Readonly<NetworkConfig>;
  connection: Connection;
  programId: PublicKey;
  usdcMint: PublicKey;
}

/**
 * Validate config, then build a Connection. Throws DevnetOnlyError / ZodError
 * on any non-devnet configuration — no network I/O happens before that.
 */
export function createDevnetContext(
  env?: Record<string, string | undefined>,
  commitment: Commitment = DEFAULT_COMMITMENT,
): DevnetContext {
  const config = env ? loadNetworkConfig(env) : loadNetworkConfig();
  const connection = new Connection(config.rpcUrl, { commitment });
  return {
    config,
    connection,
    programId: new PublicKey(config.programId),
    usdcMint: new PublicKey(config.usdcMint),
  };
}

/** Cache of endpoints already proven to be devnet (per JS runtime). */
const verifiedEndpoints = new Map<string, Promise<void>>();

/**
 * Prove the RPC serves devnet by its genesis hash. Cached per endpoint; a
 * failure is NOT cached so a transient RPC error can be retried.
 */
export function assertDevnetConnection(connection: Connection): Promise<void> {
  const key = connection.rpcEndpoint;
  let p = verifiedEndpoints.get(key);
  if (!p) {
    p = connection.getGenesisHash().then(assertDevnetGenesis);
    p.catch(() => verifiedEndpoints.delete(key));
    verifiedEndpoints.set(key, p);
  }
  return p;
}

/** Read-only PREDICT client (no signer). Safe for API routes. */
export function createReadOnlyPredictClient(ctx: DevnetContext = createDevnetContext()): PmAmmClient {
  return PmAmmClient.readOnly(ctx.connection, ctx.programId, ctx.usdcMint, { commitment: DEFAULT_COMMITMENT });
}

/** Anchor-compatible wallet backed by a local keypair (no popups). Mirrors the official burner kit. */
export function keypairWallet(kp: Keypair) {
  const sign = <T extends Transaction | VersionedTransaction>(tx: T): T => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async <T extends Transaction | VersionedTransaction>(tx: T) => sign(tx),
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) => txs.map(sign),
  };
}

/**
 * Signing PREDICT client. Awaits the devnet genesis check BEFORE returning, so
 * no transaction can be sent through it to a non-devnet cluster.
 */
export async function createSigningPredictClient(
  signer: Keypair,
  ctx: DevnetContext = createDevnetContext(),
): Promise<PmAmmClient> {
  await assertDevnetConnection(ctx.connection);
  const provider = new AnchorProvider(ctx.connection, keypairWallet(signer), {
    commitment: DEFAULT_COMMITMENT,
    preflightCommitment: DEFAULT_COMMITMENT,
  });
  return PmAmmClient.fromProvider(provider, ctx.programId, ctx.usdcMint, { commitment: DEFAULT_COMMITMENT });
}
