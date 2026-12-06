import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // API routes read the ORACLEX market registry from disk at request time.
  outputFileTracingIncludes: {
    "/api/**": ["./data/oraclex-markets.json"],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
