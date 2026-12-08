import type { Metadata } from "next";

import { Card, PageTitle } from "@/components/ui";

export const metadata: Metadata = { title: "How it works" };

const STEPS: [string, string][] = [
  ["Rules are written", "Each market fixes one Pyth feed (id + devnet Receiver account), a threshold price at exponent −8, a comparator, a target time, an observation window, a max staleness and a max confidence width."],
  ["Rules are hashed", "The canonical rules JSON is SHA-256 hashed and stored with the market. Any later edit changes the hash and is rejected as tampering."],
  ["Market is created on PREDICT", "The pm-AMM market's on-chain end time equals the rules' target timestamp exactly, and its collateral is devnet mUSDC."],
  ["Trading", "Anyone buys YES or NO with mUSDC through the pm-AMM curve (2% fee on the USDC leg, slippage-protected minimum output). Trading stops at the target time."],
  ["Evidence capture", "Inside the observation window ORACLEX reads the Pyth PriceUpdateV2 account directly from devnet and stores the raw bytes, slot and block time."],
  ["Integrity checks", "Account owner = Pyth Receiver program, exact account and feed id, Full verification level, exponent match, positive price."],
  ["Timing checks", "publishTime must be inside the window, not in the future (≤15s clock skew) and within the max staleness at capture."],
  ["Confidence + outcome", "conf/price must be within the confidence limit. Price is compared to the threshold with exact integer (BigInt) math — no floats. Any failure means no outcome is produced."],
  ["Settlement", "Only after the market expires, the authority signs resolveMarket with the engine's outcome. The winning side is never taken from a request. The signature is confirmed via RPC and the on-chain winning side is re-read and compared."],
  ["Claim", "Holders of the winning token burn it for 1 mUSDC each via claimWinnings. The full evidence trail stays public on the resolution page."],
];

export default function HowItWorks() {
  return (
    <div className="space-y-6">
      <PageTitle title="How ORACLEX resolves a market" sub="From immutable rules to a claimable payout, with evidence you can re-check at every step." />
      <ol className="grid gap-3 md:grid-cols-2">
        {STEPS.map(([t, d], i) => (
          <li key={t} className="flex gap-3 rounded-lg border border-line bg-ink-900/80 p-4">
            <span className="num grid size-7 shrink-0 place-items-center rounded bg-accent/15 text-xs text-accent">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <p className="text-sm font-medium">{t}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">{d}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Trust assumptions">
          <ul className="list-disc space-y-2 pl-4 text-sm text-muted">
            <li>
              <span className="text-fg">Single resolver authority.</span> The PREDICT program accepts the winning side from the market&apos;s authority key. It does
              not verify Pyth data on-chain. ORACLEX constrains what the authority signs, but a compromised key or operator could still sign a wrong outcome.
            </li>
            <li>
              <span className="text-fg">Public verifiability.</span> Rules hash, raw Pyth account bytes, every check and the settlement signature are published so
              anyone can recompute the outcome and compare it to the on-chain result.
            </li>
            <li>
              <span className="text-fg">No evidence → no settlement.</span> If no valid update lands in the window, the market is marked “evidence rejected” rather
              than resolved from a guess.
            </li>
          </ul>
        </Card>
        <Card title="Devnet boundaries">
          <ul className="list-disc space-y-2 pl-4 text-sm text-muted">
            <li>Solana Devnet only. The app checks the RPC&apos;s genesis hash and the mUSDC mint before any transaction.</li>
            <li>mUSDC and SOL here have no monetary value. Never send mainnet assets to these addresses.</li>
            <li>The wallet is a browser burner key kept in localStorage. It is never sent to ORACLEX servers.</li>
            <li>Devnet Pyth push feeds can pause (the ETH/USD devnet feed has been stale), which is exactly why freshness is enforced.</li>
            <li>The public devnet RPC is rate-limited; data refreshes every 15–30 s and pauses in background tabs.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
