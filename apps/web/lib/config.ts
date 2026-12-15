export const CONTRACT_MODE = process.env.NEXT_PUBLIC_CONTRACT_MODE ?? "chain";
export const SIMULATED = CONTRACT_MODE !== "chain";
export const REST_URL =
  process.env.NEXT_PUBLIC_REST_URL ?? "https://beta-hub-1317.explorer-testnet.me";
export const MOCK_URL = process.env.NEXT_PUBLIC_MOCK_URL ?? "http://localhost:8787";
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8788";
export const DENOM = "umec";
export const FAUCET_URL = "https://mec.me/en-US/faucet";
export const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL ?? "http://localhost:8789";
/** The ME ID of the team's demo agent. Its passports are labelled in the feed. */
export const DEMO_AGENT_DID = process.env.NEXT_PUBLIC_DEMO_AGENT_DID ?? "";
