import type { Metadata } from "next";
import { Suspense } from "react";

import { ResolutionExplorer } from "@/components/resolution/resolution-explorer";
import { Skeleton } from "@/components/ui";

export const metadata: Metadata = { title: "Resolution evidence" };

export default function ResolutionPage({ params }: PageProps<"/resolution/[id]">) {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <ResolutionShell params={params} />
    </Suspense>
  );
}

async function ResolutionShell({ params }: { params: PageProps<"/resolution/[id]">["params"] }) {
  const { id } = await params;
  return <ResolutionExplorer id={id} />;
}
