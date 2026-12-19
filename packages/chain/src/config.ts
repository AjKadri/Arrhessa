// The deployed passport contract (scripts/passport/deployment.json on lane-a): contract 0.2.3, code 185.
export const DEPLOYMENT = {
  chainId: "mechain_400-1",
  contract: "me1uhezckzgw0n6yzqth4vej6rtamrq0ytw4r9ar7jnsykn6k300lmsky58y2",
  codeId: 185,
  rpc: "https://beta-hub-26657.explorer-testnet.me",
  denom: "umec",
} as const;

export const explorerTxUrl = (hash: string): string =>
  `https://www.explorer-testnet.me/transactions/${hash}`;
