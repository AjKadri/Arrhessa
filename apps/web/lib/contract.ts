import { contractInfo, httpContractClient, type ContractClient } from "@arrhessa/core";
import { chainContractClient, DEPLOYMENT } from "@arrhessa/chain";
import { withFallback } from "./chain.ts";
import { MOCK_URL, SIMULATED } from "./config.ts";

/** The contract: the deployed one, or the simulation while CONTRACT_MODE=mock. */
export function contractClient(privateKey?: Uint8Array): ContractClient {
  const key = privateKey && { privateKey };
  return SIMULATED
    ? httpContractClient({ url: MOCK_URL, ...key })
    : withFallback(chainContractClient({ ...key }));
}

/** What an IOU is signed for. */
export async function contractIds(): Promise<{ chainId: string; contract: string }> {
  if (!SIMULATED) return { chainId: DEPLOYMENT.chainId, contract: DEPLOYMENT.contract };
  const info = await contractInfo(MOCK_URL);
  return { chainId: info.chain_id, contract: info.contract };
}
