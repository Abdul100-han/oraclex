/**
 * Create an ORACLEX market with an EXACT end timestamp.
 *
 * `client.send.createMarket` computes `endTs = Date.now()/1000 + durationSecs`
 * internally, so the on-chain end could drift by a second from the rules'
 * `targetTimestamp`. This mirrors its instruction sequence (SDK 0.2.0:
 * CU budget → initializeMarket → collateral ATA → depositLiquidity, one tx)
 * but passes `endTs` explicitly, then re-reads the account to prove it.
 *
 * Server/script only: requires a signing client (Builder Authority).
 */
import { CU, type PmAmmClient, randomU48 } from "@pm-amm/sdk";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, type PublicKey } from "@solana/web3.js";

import { assertDevnetCollateralMint } from "@/config/network";
import { assertDevnetConnection } from "@/lib/predict/client";
import type { MicroUsdc } from "@/lib/predict/quotes";

export const MIN_MARKET_DURATION_SECS = 300; // enforced on-chain
export const MAX_MARKET_NAME_BYTES = 64;

export interface CreateOracleMarketInput {
  name: string;
  /** Unix seconds; becomes the on-chain `endTs`. */
  endTs: number;
  /** YES seed price in bps, 100..9900. */
  initialPriceBps: number;
  seedLiquidity: MicroUsdc;
}

export interface CreatedMarket {
  marketId: number;
  marketPda: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  vault: PublicKey;
  authority: PublicKey;
  signature: string;
}

export async function createOracleMarket(client: PmAmmClient, input: CreateOracleMarketInput): Promise<CreatedMarket> {
  await assertDevnetConnection(client.connection);
  assertDevnetCollateralMint(client.collateralMint.toBase58());

  const nameBytes = new TextEncoder().encode(input.name).length;
  if (nameBytes < 1 || nameBytes > MAX_MARKET_NAME_BYTES) throw new RangeError(`market name must be 1..64 bytes (got ${nameBytes})`);
  const now = Math.floor(Date.now() / 1000);
  // +15 s margin for the tx to land before the program checks end_ts − now ≥ 300.
  if (!Number.isInteger(input.endTs) || input.endTs - now < MIN_MARKET_DURATION_SECS + 15) {
    throw new RangeError(`endTs must be ≥ ${MIN_MARKET_DURATION_SECS + 15}s in the future (got ${input.endTs - now}s)`);
  }
  if (!Number.isInteger(input.initialPriceBps) || input.initialPriceBps < 100 || input.initialPriceBps > 9_900) {
    throw new RangeError("initialPriceBps must be an integer in 100..9900");
  }
  if (input.seedLiquidity <= 0n) throw new RangeError("seedLiquidity must be > 0");

  const authority = client.walletPubkey();
  const marketId = randomU48();
  const marketPda = client.marketPda(marketId);
  const collateralAta = getAssociatedTokenAddressSync(client.collateralMint, authority);

  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }),
    await client.ix.initializeMarket({
      authority,
      marketId,
      endTs: input.endTs,
      name: input.name,
      initialPriceBps: input.initialPriceBps,
      collateralMint: client.collateralMint,
    }),
    createAssociatedTokenAccountIdempotentInstruction(authority, collateralAta, authority, client.collateralMint),
    await client.ix.depositLiquidity({
      signer: authority,
      market: marketPda,
      amount: input.seedLiquidity,
      collateralMint: client.collateralMint,
    }),
  ];
  const signature = await client.sendIxs(ixs);

  const m = await client.fetchMarket(marketPda);
  if (!m) throw new Error(`market ${marketPda.toBase58()} not found after confirmed tx ${signature}`);
  if (m.endTs.toNumber() !== input.endTs) throw new Error(`on-chain endTs ${m.endTs} != requested ${input.endTs}`);
  if (!m.authority.equals(authority)) throw new Error("on-chain authority mismatch");

  return { marketId, marketPda, yesMint: m.yesMint, noMint: m.noMint, vault: m.vault, authority, signature };
}
