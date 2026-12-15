import type { ReactNode } from "react";
import type { Person } from "./simulation";

export function Decision({ who, title, note, children }: {
  who?: Person; title: string; note: string; children: ReactNode;
}) {
  return <section className="decision" data-goal data-person={who}>
    <div id="actor" className="eyebrow">{who ? "You’re " + who : "Outcome"}</div>
    <h1 id="question">{title}</h1>
    <p id="note">{note}</p>
    <div className="actions">{children}</div>
  </section>;
}

export function Sheet({ title, sub, children, caption }: {
  title: string; sub: string; children: ReactNode; caption?: string;
}) {
  return <section className="sheet" data-handoff aria-label={title}>
    <div className="sheet-head"><h2>{title}</h2><span>{sub}</span></div>
    {children}
    {caption && <p className="caption">{caption}</p>}
  </section>;
}

export function focusDecision() {
  const origin = document.activeElement;
  requestAnimationFrame(() => {
    // Someone may already have tabbed to a control on the newly mounted card.
    if (document.activeElement !== origin && document.activeElement !== document.body) return;
    document.querySelector("article")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
}
