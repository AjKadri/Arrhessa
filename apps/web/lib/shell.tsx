import type { ReactNode } from "react";
import { Background } from "./background.tsx";
import { ChainNotice } from "./chain-notice.tsx";
import { SIMULATED } from "./config.ts";

/** The frame around the product pages: the simulation banner, the logo and a narrow column. */
export function ProductShell({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <Background />
      {SIMULATED && (
        <p className="simulated">
          <strong>Simulated contract</strong> Passports and their MEC are not on chain yet. Your
          address, ME ID and wallet balance are real testnet data.
        </p>
      )}
      <header className="app-nav">
        <a href="/" className="app-logo">
          <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
            <path d="M8 24 16 7l8 17h-4.2L16 15.6 12.2 24z" fill="currentColor" />
          </svg>
          Arrhessa
        </a>
      </header>
      <main>
        <ChainNotice />
        {children}
      </main>
    </div>
  );
}
