import type { ReactNode } from "react";
import { SIMULATED } from "./config.ts";

/** The frame around the product pages: the simulation banner and a narrow column. */
export function ProductShell({ children }: { children: ReactNode }) {
  return (
    <>
      {SIMULATED && (
        <p className="simulated">
          <strong>Simulated contract</strong> Passports and their MEC are not on chain yet. Your
          address, ME ID and wallet balance are real testnet data.
        </p>
      )}
      <main>{children}</main>
    </>
  );
}
