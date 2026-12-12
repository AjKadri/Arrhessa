export const CONTRACT_MODE = process.env.NEXT_PUBLIC_CONTRACT_MODE ?? "mock";
export const SIMULATED = CONTRACT_MODE !== "chain";
export const REST_URL =
  process.env.NEXT_PUBLIC_REST_URL ?? "https://beta-hub-1317.explorer-testnet.me";
export const MOCK_URL = process.env.NEXT_PUBLIC_MOCK_URL ?? "http://localhost:8787";
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8788";
export const DENOM = "umec";
export const FAUCET_URL = "https://mec.me/en-US/faucet";
export const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL ?? "http://localhost:8789";
/** Where a transaction can be looked up: the hash is appended. Unused while simulated. */
export const EXPLORER_TX_URL = process.env.NEXT_PUBLIC_EXPLORER_TX_URL;
