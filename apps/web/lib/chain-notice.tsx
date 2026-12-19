"use client";

import { useSyncExternalStore } from "react";
import { chainReads } from "./chain-read.ts";

const messages = {
  proxy: "Can't reach the ME testnet from your network. Retrying through our server…",
  down: "The ME testnet isn't answering. Your wallet and progress are saved; this page keeps trying.",
};

/** Says what is happening whenever the chain is not being read the usual way. */
export function ChainNotice() {
  const route = useSyncExternalStore(chainReads.subscribe, chainReads.route, () => "direct");
  if (route === "direct") return null;
  return (
    <p className="chain-notice" role="status">
      {messages[route as keyof typeof messages]}
    </p>
  );
}
