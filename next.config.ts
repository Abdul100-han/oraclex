import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // API routes read the market registry + resolution evidence store from disk
  // at request time; ship both with every serverless function.
  outputFileTracingIncludes: {
    "/api/**": ["./data/oraclex-markets.json", "./data/oraclex-resolutions.json"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // @anchor-lang/core's browser bundle contains an unreachable require("fs")
    // (NodeWallet.local). Stub it for client bundles only; server keeps real fs.
    resolveAlias: {
      fs: { browser: "./src/lib/client/shims/empty.ts" },
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
