// When the demo agent acts. Pure, so it can be tested without a chain or a clock.

export interface Schedule {
  /** Paid calls in each active hour. */
  callsPerHour: number;
  /** First and last UTC hour (inclusive) in which it makes calls. */
  activeFrom: number;
  activeTo: number;
  /** The UTC hour after which the day's rogue run may happen. */
  rogueHour: number;
  /** No rogue run once the owner's DID has this many strikes. The third freezes the DID. */
  rogueMaxStrikes: number;
}

export const DEFAULT_SCHEDULE: Schedule = {
  callsPerHour: 1,
  activeFrom: 7,
  activeTo: 18,
  rogueHour: 14,
  rogueMaxStrikes: 2,
};

export interface Progress {
  /** "YYYY-MM-DDTHH" of the last hour whose calls were made. */
  lastCallHour?: string;
  /** "YYYY-MM-DD" of the last rogue run. */
  lastRogueDay?: string;
}

/** Left in the team wallet for the gas of its own transactions. */
const GAS_RESERVE = 10_000_000n; // 0.1 MEC

/** Whether the wallet can put `amount` more into the vault and still pay gas. */
export const canRefill = (balance: bigint, amount: bigint) => balance >= amount + GAS_RESERVE;

export const hourKey = (now: Date) => now.toISOString().slice(0, 13);
export const dayKey = (now: Date) => now.toISOString().slice(0, 10);

export function callsDue(now: Date, done: Progress, s: Schedule): number {
  const hour = now.getUTCHours();
  if (hour < s.activeFrom || hour > s.activeTo) return 0;
  return done.lastCallHour === hourKey(now) ? 0 : s.callsPerHour;
}

export function rogueDue(now: Date, done: Progress, strikes: number, s: Schedule): boolean {
  return (
    now.getUTCHours() >= s.rogueHour &&
    done.lastRogueDay !== dayKey(now) &&
    strikes < s.rogueMaxStrikes
  );
}

/** "7-18" or "7" into a first and last hour. */
export function hours(text: string): [number, number] {
  const [from, to = from] = text.split("-").map(Number);
  if (![from, to].every((h) => Number.isInteger(h) && h! >= 0 && h! <= 23) || from! > to!) {
    throw new Error(`"${text}" is not an hour range like 7-18`);
  }
  return [from!, to!];
}
