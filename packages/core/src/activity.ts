// What happened to passports, as the indexer reads it. The mock server and the demo APIs serve
// this over HTTP now; packages/chain will implement ActivitySource from transactions later.

export interface Activity {
  /** Position in its source's log, from 1. */
  id: number;
  /** Milliseconds. */
  time: number;
  passportId: string;
  /** A contract event type, or "created", "revoked" or "call". */
  type: string;
  attributes: Record<string, string>;
  /** Set only for something that is on chain. */
  txHash?: string;
}

export interface ActivityPage {
  /** Changes when the log starts over, so a reader knows to forget what it had. */
  log: string;
  records: Activity[];
}

export interface ActivitySource {
  /** Records with an id above `after`, oldest first. */
  read(after: number): Promise<ActivityPage>;
}

export const PAGE_SIZE = 500;

export function httpActivitySource(url: string): ActivitySource {
  return {
    async read(after) {
      const response = await fetch(`${url}?after=${after}`);
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return (await response.json()) as ActivityPage;
    },
  };
}

/**
 * What the feed calls an event. The contract's `passport_created` is "created" here, as it was
 * when creation was read from the wasm action.
 */
export const activityType = (eventType: string): string =>
  eventType === "passport_created" ? "created" : eventType;
