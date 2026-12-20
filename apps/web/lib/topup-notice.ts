// What a new user reads about the free top-up.

/** None of these is the user's doing, and the faucet for MEC can be down too. */
const BY_HAND =
  "You can claim test MEC on the faucet's main tab. If that faucet is down, try again later.";

/** Outcomes our own top-up cannot fix on a retry, so the user is offered the faucet. */
const byHand: Record<string, string> = {
  empty: `Our free top-up wallet is empty. Your wallet and ME ID are fine. ${BY_HAND}`,
  already: `This address already had its top-up. If you have spent it: ${BY_HAND}`,
  id_already: `Your ME ID already had its free top-up, on another wallet. ${BY_HAND}`,
  daily_cap: `Our free top-ups are used up for today and start again at 00:00 UTC. ${BY_HAND}`,
  not_configured: `Top-ups are not set up here. ${BY_HAND}`,
};

const waiting: Record<string, string> = {
  sent: "Sent. Waiting for the chain to show it.",
  pending: "A top-up is on its way.",
};

export const RETRY = "The top-up did not go through yet. Retry in a moment.";

export function topupNotice(result: string): { text: string; byHand: boolean } {
  const text = byHand[result];
  return text ? { text, byHand: true } : { text: waiting[result] ?? RETRY, byHand: false };
}
