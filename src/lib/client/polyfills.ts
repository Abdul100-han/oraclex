/**
 * Browser polyfills for the Solana / Anchor stack. Import FIRST in any client
 * module that touches @solana/web3.js, @anchor-lang/core or @pm-amm/sdk.
 * (pm-AMM docs: bundlers may not provide a global Buffer.)
 */
import { Buffer } from "buffer";

if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export {};
