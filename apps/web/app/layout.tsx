import type { ReactNode } from "react";
import { SIMULATED } from "../lib/config.ts";
import "./globals.css";

export const metadata = { title: "Arrhessa" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {SIMULATED && (
          <p className="simulated">
            <strong>Simulated contract</strong> Passports and their MEC are not on chain yet. Your
            address, ME ID and wallet balance are real testnet data.
          </p>
        )}
        <main>{children}</main>
      </body>
    </html>
  );
}
