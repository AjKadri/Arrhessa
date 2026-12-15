import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@arrhessa/chain", "@arrhessa/core", "@arrhessa/mock", "@arrhessa/sdk"],
  // Stops `next dev` writing agent instruction files into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  env: {
    // "chain", or "mock" for the simulation. Read at build time.
    NEXT_PUBLIC_CONTRACT_MODE: process.env.CONTRACT_MODE ?? "chain",
  },
};

export default config;
