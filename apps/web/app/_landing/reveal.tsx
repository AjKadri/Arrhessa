"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Fades in and rises once when it scrolls into view. */
export function Reveal({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        el.classList.add("in");
        seen.disconnect();
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={ref} className="lp-reveal" style={{ transitionDelay: `${Math.min(delay, 0.24)}s` }}>
      {children}
    </div>
  );
}
