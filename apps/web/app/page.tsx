import { Reveal } from "./_landing/reveal.tsx";
import { Background } from "../lib/background.tsx";
import { LivePassport } from "./_landing/hero.tsx";
import { HeroNumbers } from "./_landing/interactive.tsx";
import { Walkthrough } from "./_landing/walkthrough.tsx";
import { Comparison, Faq, Proof, TryItSection } from "./_landing/sections.tsx";
import "./_landing/landing.css";

export default function Landing() {
  return (
    <div className="lp">
      <Background />
      <header className="lp-nav">
        <a href="/" className="lp-logo">
          <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
            <path d="M8 24 16 7l8 17h-4.2L16 15.6 12.2 24z" fill="currentColor" />
          </svg>
          Arrhessa
        </a>
        <a className="lp-btn lp-btn-small" href="/app">
          Open app
        </a>
      </header>

      <main className="lp-main">
        <section className="lp-hero">
          <div className="lp-hero-copy">
            <h1>Let your agent spend. Hold it to account.</h1>
            <p className="lp-lead">
              Give your AI agent a passport: a budget, a bond and a revoke switch, held on chain.
              APIs get paid per call. An agent that overspends is refused, and its owner takes a
              strike.
            </p>
            <HeroNumbers />
            <div className="lp-actions">
              <a className="lp-btn" href="/app">
                Open app →
              </a>
              <a
                className="lp-btn lp-btn-ghost"
                href="https://youtu.be/3JxFYf7hcKU"
                target="_blank"
                rel="noopener"
              >
                Watch the demo (3 min)
              </a>
            </div>
          </div>
          <LivePassport />
        </section>

        <section className="lp-section lp-walk-section lp-dense" id="how">
          <Reveal>
            <h2>One passport, start to finish</h2>
          </Reveal>
          <Walkthrough />
        </section>

        <section className="lp-section lp-dense">
          <Reveal>
            <h2>What a passport adds</h2>
          </Reveal>
          <Comparison />
        </section>

        <section className="lp-section lp-dense">
          <Reveal>
            <h2>See what your bond covers</h2>
          </Reveal>
          <TryItSection />
        </section>

        <section className="lp-section lp-dense">
          <Reveal>
            <h2>Proof, not promises</h2>
          </Reveal>
          <Proof />
        </section>

        <section className="lp-section lp-dense">
          <Reveal>
            <h2>Questions</h2>
          </Reveal>
          <Faq />
        </section>

        <section className="lp-cta lp-dense">
          <Reveal>
            <h2>Give your first agent a passport.</h2>
            <p className="lp-lead">It takes a wallet in your browser and a test ME ID.</p>
            <a className="lp-btn" href="/app">
              Open app →
            </a>
          </Reveal>
        </section>
      </main>

      <footer className="lp-footer">
        <span>Arrhessa · built for HARBOR, the MetaEarth Hackathon 2026</span>
        <nav>
          <a href="/app">App</a>
          <a href="https://youtu.be/3JxFYf7hcKU" target="_blank" rel="noopener">
            Demo video
          </a>
          <a href="https://github.com/AjKadri/Arrhessa" target="_blank" rel="noopener">
            GitHub
          </a>
        </nav>
      </footer>
    </div>
  );
}
