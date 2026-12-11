/** What the agent has signed to one payee so far. */
export interface PayeeState {
  seq: bigint;
  cumulative: bigint;
}

/** Everything signed under one passport, by payee. */
export type PassportState = Readonly<Record<string, PayeeState>>;

export interface PayeeStore {
  /**
   * Atomically replaces the state under `key` with `change(current)`. Resolves only once the
   * new state is stored, so a seq is on record before anything is signed with it. If `change`
   * throws, nothing is stored and the promise rejects with that error.
   */
  update(key: string, change: (current: PassportState) => PassportState): Promise<PassportState>;
}

/** For tests and throwaway agents: forgets everything on exit, so seqs would be reused. */
export function memoryStore(): PayeeStore {
  const states = new Map<string, PassportState>();
  return {
    async update(key, change) {
      const next = change(states.get(key) ?? {});
      states.set(key, next);
      return next;
    },
  };
}
