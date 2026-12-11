/** What the agent has signed to one payee so far. */
export interface PayeeState {
  seq: bigint;
  cumulative: bigint;
}

export interface PayeeStore {
  /**
   * Atomically replaces the state under `key` with `change(current)`. Resolves only once the
   * new state is stored, so a seq is on record before anything is signed with it.
   */
  update(key: string, change: (current: PayeeState) => PayeeState): Promise<PayeeState>;
}

export const EMPTY: PayeeState = { seq: 0n, cumulative: 0n };

/** For tests and throwaway agents: forgets everything on exit, so seqs would be reused. */
export function memoryStore(): PayeeStore {
  const states = new Map<string, PayeeState>();
  return {
    async update(key, change) {
      const next = change(states.get(key) ?? EMPTY);
      states.set(key, next);
      return next;
    },
  };
}
