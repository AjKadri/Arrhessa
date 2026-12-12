import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@arrhessa/core", "@arrhessa/sdk"],
  // Stops `next dev` writing agent instruction files into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  env: {
    // "mock" until packages/chain exists. Read at build time.
    NEXT_PUBLIC_CONTRACT_MODE: process.env.CONTRACT_MODE ?? "mock",
  },
};

export default config;
