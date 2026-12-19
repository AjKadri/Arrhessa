/** The demo agent's passport, shown when there is nothing live to choose from. */
const DEMO_PASSPORT = "5";

/** Which passport the landing card shows. Undefined while the feed has not answered yet. */
export function heroFocus(
  events: { type: string; passportId: string; ownerDid?: string }[] | undefined,
  demoDid: string,
  feedDown: boolean,
): string | undefined {
  if (!events) return feedDown ? DEMO_PASSPORT : undefined;
  const mine = demoDid ? events.find((e) => e.ownerDid === demoDid) : undefined;
  return (mine ?? events.find((e) => e.type === "call") ?? events[0])?.passportId ?? DEMO_PASSPORT;
}
