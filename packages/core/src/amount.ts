/** MEC has 8 decimals on chain, whatever the docs say. */
export const MEC_DECIMALS = 8;
const ONE = 10n ** BigInt(MEC_DECIMALS);

/** "0.01" -> 1000000n. Rejects anything it would have to round. */
export function parseMec(text: string): bigint {
  const match = /^(\d{1,20})(?:\.(\d{1,8}))?$/.exec(text.trim());
  if (!match) throw new Error(`"${text}" is not an amount with at most 8 decimals`);
  return BigInt(match[1]!) * ONE + BigInt((match[2] ?? "").padEnd(MEC_DECIMALS, "0"));
}

export function formatMec(amount: bigint | string): string {
  const value = BigInt(amount);
  const fraction = (value % ONE).toString().padStart(MEC_DECIMALS, "0").replace(/0+$/, "");
  return `${value / ONE}${fraction && `.${fraction}`}`;
}
