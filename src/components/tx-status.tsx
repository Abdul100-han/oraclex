"use client";

import { CheckCircle2, CircleAlert, Loader2 } from "lucide-react";

import { ExtLink } from "@/components/ui";
import { shortAddr, solscanTx } from "@/lib/client/format";
import type { TxPhase } from "@/lib/client/tx-flow";

export function TxStatus({ state }: { state: TxPhase }) {
  if (state.phase === "idle") return null;
  const sigLink = (sig: string) => (
    <ExtLink href={solscanTx(sig)} className="num">
      {shortAddr(sig, 8)}
    </ExtLink>
  );
  switch (state.phase) {
    case "signing":
      return (
        <Line tone="text-warn" icon={<Loader2 className="size-4 animate-spin" />}>
          Signing locally &amp; sending to devnet…
        </Line>
      );
    case "submitted":
      return (
        <Line tone="text-warn" icon={<Loader2 className="size-4 animate-spin" />}>
          Submitted {sigLink(state.signature)} — awaiting RPC confirmation…
        </Line>
      );
    case "confirmed":
      return (
        <Line tone="text-ok" icon={<CheckCircle2 className="size-4" />}>
          Confirmed ({state.confirmationStatus ?? "confirmed"}
          {state.slot ? <span className="num"> @ slot {state.slot}</span> : null}) {sigLink(state.signature)}
        </Line>
      );
    case "unknown":
      return (
        <Line tone="text-warn" icon={<CircleAlert className="size-4" />}>
          Not yet confirmed: {state.message} {sigLink(state.signature)}
        </Line>
      );
    case "failed":
      return (
        <Line tone="text-bad" icon={<CircleAlert className="size-4" />}>
          {state.message} {state.signature ? sigLink(state.signature) : null}
        </Line>
      );
  }
}

function Line({ tone, icon, children }: { tone: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="status" aria-live="polite" className={`flex items-start gap-2 rounded-md border border-line bg-ink-850 px-3 py-2 text-sm ${tone}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
