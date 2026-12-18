import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

const description =
  "Give your AI agent a spending passport: a budget, a bond and a revoke switch held on chain. APIs get paid per call; an agent that overspends is refused and its owner takes a strike.";

export const metadata: Metadata = {
  // Link previews need a full address for the image; without this it points at localhost.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://arrhessa.ajkadri.dev"),
  title: "Arrhessa: let your agent spend, hold it to account",
  description,
  openGraph: {
    title: "Arrhessa",
    description,
    images: [{ url: "/og.png", width: 1200, height: 630 }],
  },
  twitter: { card: "summary_large_image", images: ["/og.png"] },
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
