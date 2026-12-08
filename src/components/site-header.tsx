"use client";

import { Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { micro, shortAddr } from "@/lib/client/format";
import { useBurner } from "@/lib/client/wallet-provider";

const NAV = [
  { href: "/markets", label: "Markets", match: (p: string) => p === "/" || p.startsWith("/markets") || p.startsWith("/resolution") },
  { href: "/portfolio", label: "Portfolio", match: (p: string) => p.startsWith("/portfolio") },
  { href: "/how-it-works", label: "How it works", match: (p: string) => p.startsWith("/how-it-works") },
];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="flex items-center gap-1 text-sm">
      {NAV.map((n) => {
        const active = n.match(path);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={`rounded px-2.5 py-1.5 transition-colors ${active ? "bg-ink-800 text-fg" : "text-muted hover:text-fg"}`}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function NavLinksFallback() {
  return (
    <nav className="flex items-center gap-1 text-sm">
      {NAV.map((n) => (
        <Link key={n.href} href={n.href} className="rounded px-2.5 py-1.5 text-muted hover:text-fg">
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

export function WalletChip() {
  const { publicKey, balances } = useBurner();
  return (
    <Link
      href="/portfolio"
      className="flex items-center gap-2 rounded-md border border-line bg-ink-900 px-2.5 py-1.5 text-xs hover:border-line-strong"
      title="Devnet burner wallet (stored in this browser only)"
    >
      <Wallet className="size-3.5 text-accent" aria-hidden />
      {publicKey ? (
        <>
          <span className="num text-fg">{shortAddr(publicKey)}</span>
          {balances && (
            <span className="num hidden text-muted sm:inline">
              {micro(balances.usdcMicro)} mUSDC · {balances.sol.toFixed(3)} SOL
            </span>
          )}
        </>
      ) : (
        <span className="text-muted">burner…</span>
      )}
    </Link>
  );
}
