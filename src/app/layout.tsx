import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";

import { NavLinks, NavLinksFallback, WalletChip } from "@/components/site-header";
import { WalletProvider } from "@/lib/client/wallet-provider";

import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "ORACLEX — Pyth-resolved prediction markets (Devnet)", template: "%s · ORACLEX" },
  description: "Deterministic, evidence-backed prediction markets on Solana Devnet, resolved from Pyth price data and traded on the PREDICT pm-AMM.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      <body className="flex min-h-dvh flex-col">
        <div role="status" className="border-b border-warn/30 bg-warn/10 px-4 py-1.5 text-center text-xs text-warn">
          <strong className="font-semibold">SOLANA DEVNET · NO REAL VALUE.</strong> Test tokens only (mUSDC). Never send mainnet funds to these addresses.
        </div>
        <WalletProvider>
          <header className="sticky top-0 z-20 border-b border-line bg-ink-950/90 backdrop-blur">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2.5">
              <div className="flex items-center gap-6">
                <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
                  <span className="grid size-6 place-items-center rounded bg-gradient-to-br from-accent to-electric text-[11px] font-bold text-ink-950">OX</span>
                  ORACLEX
                </Link>
                <Suspense fallback={<NavLinksFallback />}>
                  <NavLinks />
                </Suspense>
              </div>
              <WalletChip />
            </div>
          </header>
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        </WalletProvider>
        <footer className="border-t border-line px-4 py-5 text-xs text-faint">
          <div className="mx-auto max-w-6xl space-y-1">
            <p>
              <strong className="text-muted">Resolution disclosure:</strong> outcomes are computed deterministically from Pyth price evidence by the ORACLEX
              engine, but the on-chain <span className="num">resolveMarket</span> transaction is signed by a single ORACLEX market authority key. The PREDICT
              program trusts that authority; it does not verify Pyth data on-chain. Evidence and rules are published so anyone can re-check the outcome.
            </p>
            <p>Built on the PREDICT pm-AMM · Pyth push oracle · Solana Devnet. Not financial advice; no real value.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
