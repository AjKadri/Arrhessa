import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@arrhessa/core"],
  env: {
    // "mock" until packages/chain exists. Read at build time.
    NEXT_PUBLIC_CONTRACT_MODE: process.env.CONTRACT_MODE ?? "mock",
  },
};

export default config;
