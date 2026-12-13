import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { guideFor, handoffFor } from "./guide";
import { createRoot } from "react-dom/client";
import {
  ArrowRight, ArrowRightLeft, Check, CircleHelp, Clock3, Coins, Eye, History, LockKeyhole,
  Printer, RotateCcw, UserRoundCheck, Vote, Users, ChevronRight, MessageSquareText, CalendarDays,
} from "lucide-react";
import { practiceActions, practiceOutcome, previewRule } from "../../packages/domain/src/practice-preview";
import type { PracticeRule } from "../../packages/domain/src/practice-types";
import {
  applyMove, asDate, choiceNames, context, euros, firstSlot, labels, nextSlot, offer, openCase, peerReply,
  previousWork, seats, type Entry, type Move, type Peer, type PeerPhase, type Person, type Practice,
} from "./simulation";

const cases = [
  { title: "Friday review", kind: "Peer commitment", icon: ArrowRightLeft, id: "PEER", as: "Bee", slug: "friday-review" },
  { title: "Repair desk", kind: "Volunteer shift", icon: UserRoundCheck, id: "SHIFT", as: "Bee", slug: "repair-desk" },
  { title: "Team calendar", kind: "Spending advice", icon: Coins, id: "ADVICE", as: "Ari", slug: "team-calendar" },
  { title: "Collection hours", kind: "Trial by consent", icon: MessageSquareText, id: "CONSENT", as: "Ari", slug: "collection-hours" },
  { title: "Tool library", kind: "Council ballot", icon: Vote, id: "BALLOT", as: "Ari", slug: "tool-library" },
] as const;

function fresh() {
  return {
    PEER: offer(), SHIFT: openCase("SHIFT"), ADVICE: openCase("ADVICE"),
    CONSENT: openCase("CONSENT"), BALLOT: openCase("BALLOT"),
  };
}
type Seat = { person: Person; switchTo: (to: Person) => void };
type RuleNames = Record<PracticeRule, string>;
const ruleNames: RuleNames = {
  NO_BLOCK: "75% and no blocks", MAJORITY: "Majority of all seats", ALL_RESPOND: "More yes than no, all respond",
};

function Artwork() {
  return <svg className="scene" viewBox="0 0 290 105" aria-hidden>
    <circle cx="207" cy="38" r="27" fill="#efb369" />
    <path fill="#c9dfd5" d="M3 93Q44 47 98 62T195 67Q250 42 290 93Z" />
    <path fill="#79ad9e" d="M2 93Q63 88 95 69T171 69Q215 87 289 93Z"/>
    <path fill="#fff9ea" stroke="#164c47" strokeWidth="2" d="M95 91V48L128 23L162 48V91Z" />
    <path fill="#378276" stroke="#164c47" strokeWidth="2" d="M162 48L128 23H179L213 48V91H162Z"/>
    <path fill="none" stroke="#164c47" strokeWidth="3" d="M87 52L128 21L165 50H219M106 63H118V76H106ZM138 91V62H151V91"/>
    <circle cx="129" cy="44" r="5" fill="#df9262" />
    <path fill="#164c47" d="M38 82Q38 26 51 23Q64 26 64 82ZM68 88Q68 51 77 48Q86 51 86 88ZM225 87Q225 44 239 38Q253 44 253 87Z"/>
    <path fill="none" stroke="#164c47" strokeWidth="2" strokeLinecap="round" d="M13 93H278M51 82V93M77 84V93M239 84V93M71 21q5-1 8 4 4-5 8-4m0-9q4 0 6 3 4-4 7-3" />
    <path fill="#246d60" d="M64 93Q78 74 110 84Q122 82 135 93ZM130 93Q163 76 186 86Q209 60 240 93Z" />
  </svg>;
}

function Switch({ to, switchTo }: { to: Person; switchTo: Seat["switchTo"] }) {
  return <button className="main" data-go={to} onClick={() => switchTo(to)}>Continue as {to}<ArrowRight/></button>;
}

function Timeline({ entries }: { entries: Entry[] }) {
  return <section className="history"><h3><History/>How we got here</h3>
    <ol>{entries.slice().reverse().map((item, index) =>
      <li key={entries.length - index}><b>{item.by}</b> · {item.title}<div>{item.detail}</div></li>
    )}</ol>
  </section>;
}

function Handoff({ label, children }: { label: string; children: ReactNode }) {
  return <section className="effect" data-handoff>
    <h3><Check/>{label}</h3><div>{children}</div>
  </section>;
}

function PeerCase({ person, switchTo, peer, set }: Seat & { peer: Peer; set: (p: Peer) => void }) {
  const { slot, phase, by, entries } = peer;
  const accepted = phase === "ACCEPT";
  const live = phase === "OFFER" || phase === "COUNTER";
  const privateView = person !== "Eli";
  const other = by === "Ari" ? "Bee" : "Ari";
  function send(move: Exclude<PeerPhase, "OFFER">) {
    set(peerReply(peer, person, move));
  }
  return <div className="columns" data-state={phase}>
    <section>
      <div className="private">
        {privateView && <>
          <div className="kicker"><LockKeyhole/>Only Ari and Bee</div>
          <h2>{live ? (phase === "OFFER" ? "Can Ari help on Friday?" : "Do the new hours work?") :
            accepted ? "Friday is confirmed." : phase === "DECLINE" ? "Friday was declined." : "The offer was withdrawn."}</h2>
          {live && <>
            <p>{phase === "OFFER" ? "Ari offered to review the library proposal during this slot." : by + " suggested a new time for Ari to review the library proposal."}</p>
            <div className="when"><CalendarDays/><div><small>Friday 12 March 2027</small><strong>{slot}</strong></div></div>
            {person === by ? <>
              <p>Waiting for {other}. Friday is still unconfirmed.</p>
              <div className="buttons"><Switch to={other} switchTo={switchTo}/><button onClick={() => send("WITHDRAW")}>Withdraw</button></div>
            </> : <>
              <p className="hint">Accepting shares the review and agreed hours with the team. Ari owns the work. You appear as the author.</p>
              <div className="buttons">
                <button className="main" onClick={() => send("COUNTER")}>Suggest {slot === firstSlot ? nextSlot : firstSlot}</button>
                <button onClick={() => send("ACCEPT")}>Accept</button>
                <button onClick={() => send("DECLINE")}>Decline</button>
              </div>
            </>}
          </>}
          {!live && <div className="buttons"><Switch to="Eli" switchTo={switchTo}/></div>}
        </>}
        {!privateView && <>
          <div className="kicker"><Eye/>Team view</div><h2>What can Eli count on?</h2>
          <p>The team sees accepted work. Personal offers and replies stay between the two people involved.</p>
        </>}
      </div>
      <Handoff label="Shared work">
        <p>{previousWork}</p>
        {accepted ? <p>Ari reviews the library proposal on Friday 12 March, {slot}. Action author · {by}</p> :
          <p>No Friday review on the team calendar.</p>}
      </Handoff>
    </section>
    <aside className="private">
      {privateView ? <Timeline entries={entries}/> : <section><h3><Users/>Team handoff</h3><p>Print the shared work to see the record available to a substitute.</p>
        <Switch to={live ? other : "Ari"} switchTo={switchTo}/></section>}
      <p className="hint">This is a simulated two-person exchange. It creates no real assignments.</p>
    </aside>
  </div>;
}

type Player = Seat & { practice: Practice; set: (next: Practice) => void };
type Controls = { practice: Practice; person: Person; send: (step: Move) => void; switchTo: Seat["switchTo"] };
function Quote({ practice, person, send, switchTo }: Controls) {
  const { state } = practice;
  const [amount, setAmount] = useState("301");
  const [recurring, setRecurring] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const quoted = state.amountCents !== undefined;
  const quote = <div className="quote">
    <label>One-time quote (€)
      <input type="text" inputMode="decimal" maxLength={10} value={amount} onChange={e => setAmount(e.target.value)}/>
    </label>
    <label className="check"><input type="checkbox" checked={recurring} onChange={e => setRecurring(e.target.checked)}/>Renews automatically</label>
    <div className="buttons">
      <button className="main" onClick={() => {
        const value = amount.trim().replace(",", ".");
        const valid = /^\d+(?:\.\d{1,2})?$/.test(value);
        setInvalid(!valid);
        if (valid) send({ kind: "QUOTE", recurring, amountCents: Math.round(Number(value) * 100),
          evidence: "Supplier estimate for a one-month trial." });
      }}>Submit quote</button>
      <button onClick={() => { setAmount("270"); setInvalid(false); setRecurring(false); }}>Use €270</button>
    </div>
    {invalid && <p role="alert">Use a nonnegative amount with up to two decimal places.</p>}
  </div>;
  if (person === "Eli") return <><p>Eli can read this record. Ari proposes the quote and Bee gives advice.</p>
    <Switch to={quoted && !state.advice.Bee ? "Bee" : "Ari"} switchTo={switchTo}/></>;
  if (!quoted) return person === "Ari" ? <>
    <p className="hint">Try €301 first to see how the spending limit works. No money moves.</p>{quote}
  </> : <><p>Ari needs to enter the quote before Bee can advise.</p><Switch to="Ari" switchTo={switchTo}/></>;
  return <>
    {state.advice.Bee ? <div className="buttons">{person === "Ari"
      ? <button className="main" onClick={() => send({ kind: "DECIDE", evidence: "The supplier confirmed a one-time payment, cancellation and export access." })}>Approve {euros(state.amountCents!)}</button>
      : <Switch to="Ari" switchTo={switchTo}/>}</div>
      : person === "Bee"
        ? <button className="main" onClick={() => send({ kind: "ADVISE", evidence: "Confirm cancellation and export our data before the trial ends." })}>Advise on cancellation and export</button>
        : <><p>Bee must review the quote before Ari can decide.</p><Switch to="Bee" switchTo={switchTo}/></>}
    {person === "Ari" && <details><summary>Change the quote</summary><p className="hint">A new quote requires fresh advice.</p>{quote}</details>}
  </>;
}

function Consent({ practice: { state }, person, send, switchTo }: Controls) {
  const blocked = Object.values(state.decisions).includes("BLOCK");
  const missing = state.eligibleIds.find(id => !state.decisions[id]) as Person | undefined;
  if (blocked) return <>
    <p className="notice">Eli objected. The last accessible bus leaves at 17:45 UTC. A later start would exclude some members.</p>
    {person === "Ari" && state.revision === 1 ? <button className="main" onClick={() => send({
      kind: "REVISE", terms: "Open from 17:00 to 18:30 UTC for four weeks. Check staffing after two weeks.",
      evidence: "An early option preserves access to the bus.",
    })}>Offer 17:00–18:30 UTC</button> : <Switch to="Ari" switchTo={switchTo}/>}
  </>;
  if (missing) return <><p>Bee and Eli must each approve the new window. Earlier replies stay in the history.</p>
    {person !== "Ari" && !state.decisions[person]
      ? <button className="main" onClick={() => send({ kind: "RESPOND", choice: "YES", evidence: person === "Eli"
        ? "The 17:00 start leaves time to catch the last bus." : "We can staff both ends of this window." })}>Consent as {person}</button>
      : <Switch to={missing} switchTo={switchTo}/>}</>;
  return <><p>Both delegates agreed. Ari can now start the four-week trial.</p>
    {person === "Ari" ? <button className="main" onClick={() => send({ kind: "DECIDE",
      evidence: "Both delegates consented to the revised hours for the trial only." })}>Start trial</button> : <Switch to="Ari" switchTo={switchTo}/>}</>;
}

function Ballot({ practice: { state }, person, send, switchTo }: Controls) {
  const [rule, setRule] = useState<PracticeRule>("NO_BLOCK");
  const result = previewRule(rule, state.eligibleIds.map(id => state.decisions[id] ?? null));
  const passed = practiceOutcome(state) === "MET";
  return <>
    <label>Compare a rule
      <select value={rule} onChange={e => setRule(e.target.value as PracticeRule)}>
        {Object.entries(ruleNames).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </select>
    </label>
    <p className="notice" data-preview={result}>
      {result === "REVIEW" ? "Review required. This comparison cannot interpret a block." : result === "MET" ?
        "The threshold is met." : "The block prevents approval."} Comparing rules leaves every vote and the adopted rule intact.
    </p>
    <div className="buttons">
      {person === "Ari" ? <button className="main" onClick={() => send({
        kind: "DECIDE", evidence: passed ? "The council accepted the location after access was confirmed." :
          "Eli’s objection prevents approval under the adopted rule.",
      })}>{passed ? "Record approval" : "Record rejection"}</button> : <Switch to="Ari" switchTo={switchTo}/>}
      {person === "Eli" && !passed && <button onClick={() => send({ kind: "RESPOND", choice: "YES",
        evidence: "I checked the newly opened step-free side entrance." })}>Imagine a ramp and vote yes</button>}
    </div>
  </>;
}

function PracticeCase({ person, switchTo, practice, set }: Player) {
  const { state, now, entries } = practice;
  const [error, setError] = useState<{ person: Person; message: string }>();
  const allowed = practiceActions(state, context(person, now));
  const active = state.phase === "ACTIVE";
  const open = state.phase === "OPEN";
  function send(step: Move) {
    try {
      set(applyMove(practice, person, step));
      setError(undefined);
    } catch (err) {
      setError({ person, message: err instanceof Error ? err.message : "Cannot record this step." });
    }
  }
  const control = { person, switchTo, practice, send };
  return <div className="columns" data-state={state.phase}>
    <section>
      <div className="kicker">Revision {state.revision} · {labels[state.phase]}</div>
      <h2>{state.title}</h2>
      <p>{state.terms}</p>
      {state.method === "ADVICE" && state.amountCents !== undefined && <>
        <p className="response"><b>Quote</b> {euros(state.amountCents)} once</p>
        {state.advice.Bee && <p className="response"><b>Bee’s advice</b> {state.advice.Bee}</p>}
      </>}
      {state.method === "SHIFT" && <p className="response"><b>Shift owner</b> {state.ownerId ?? "Unfilled"}</p>}
      {(state.method === "CONSENT" || state.method === "BALLOT") && <>
        <ul className="responses">{state.eligibleIds.map(id =>
          <li key={id} data-choice={state.decisions[id]}><b>{id}</b> {choiceNames[state.decisions[id]] ?? "Pending"}</li>
        )}</ul>
        {state.method === "BALLOT" && <p>Adopted rule · {ruleNames[state.rule!]}</p>}
      </>}
      <div className="interactive" key={person}>
        {open && state.method === "ADVICE" && <Quote {...control}/>}
        {open && state.method === "CONSENT" && <Consent {...control}/>}
        {open && state.method === "BALLOT" && <Ballot {...control}/>}
        {open && state.method === "SHIFT" && (allowed.includes("CLAIM")
          ? <>
            <p>{state.passed.includes(person) ? "You passed. The shift is still open." : "Passing leaves the shift open for another volunteer."}</p>
            <div className="buttons">
              <button className="main" onClick={() => send({ kind: "CLAIM" })}>Take shift</button>
              {allowed.includes("PASS") && <button onClick={() => send({ kind: "PASS" })}>Pass</button>}
            </div>
          </> : <><p>Only a trained volunteer can take the shift.</p><Switch to="Bee" switchTo={switchTo}/></>)}
        {allowed.includes("RELEASE") && <button onClick={() => send({ kind: "RELEASE" })}>Release shift</button>}
        {error?.person === person && <p role="alert">{error.message}</p>}
      </div>
      <Handoff label={active ? "In effect" : "What applies now"}>
        {active ? <>
          <p>{state.method === "SHIFT" ? state.ownerId + " covers the desk. " : ""}{state.terms}</p>
          <p><b>After expiry</b> · {state.fallback}</p>
        </> : <p>{state.fallback}</p>}
        {state.reason && <p><b>Reason</b> · {state.reason}</p>}
      </Handoff>
      {(active || open) && <div className="interactive tools">
        <button onClick={() => send({ kind: "ADVANCE" })}><Clock3/>Jump to expiry</button>
        {allowed.includes("STOP") && <button onClick={() => send({ kind: "STOP", evidence: "The coordinator ended this arrangement after review." })}>End early</button>}
      </div>}
    </section>
    <aside>
      <section className="authority"><h3><CircleHelp/>Who can act?</h3>
        <p>{state.source}</p><div><small>Authority ends</small>{asDate(state.endsAt)}</div></section>
      <Timeline entries={entries}/>
    </aside>
  </div>;
}


function route() {
  return Math.max(0, cases.findIndex(c => location.hash === "#" + c.slug));
}

function Summary({ book, select, restart }: { book: ReturnType<typeof fresh>; select: (index: number) => void; restart: () => void }) {
  return <div className="summary" data-week>
    <div className="kicker"><Check/>All five cases complete</div>
    <h2>Your team handoff</h2>
    <p>Here’s what a colleague can rely on at the end of each exercise. Each case has its own clock. Revisit a decision to try another outcome.</p>
    <ol>
      {cases.map(({ id, title, icon: Icon }, i) => {
        const entry = book[id];
        return <li key={id}>
          <h3><Icon/>{title}</h3>
          <p>{handoffFor(entry)}</p>
          {"state" in entry && <small>{entry.state.source}</small>}
          <button className="plain" aria-label={"Revisit " + title} onClick={() => select(i)}>Revisit<ArrowRight/></button>
        </li>;
      })}
    </ol>
    <div className="buttons">
      <button className="main" onClick={() => window.print()}><Printer/>Print the week</button>
      <button onClick={restart}><RotateCcw/>Try a new week</button>
    </div>
  </div>;
}

function App() {
  const [book, setBook] = useState(fresh);
  const [index, setIndex] = useState(route);
  const current = cases[index];
  const [person, setPerson] = useState<Person>(current.as);
  const [resets, setResets] = useState(0);
  const [summary, setSummary] = useState(false);
  const article = useRef<HTMLElement>(null);
  const entry = book[current.id];
  const guides = cases.map(c => guideFor(book[c.id], c.id === "PEER" && person === "Eli"));
  const done = guides.filter(g => g.done).length;
  const goal = guides[index];
  const allDone = done === cases.length;
  let nextIndex = (index + 1) % cases.length;
  while (!allDone && guides[nextIndex].done) nextIndex = (nextIndex + 1) % cases.length;

  const focusArticle = useCallback(() => {
    requestAnimationFrame(() => {
      article.current?.focus({ preventScroll: true });
      article.current?.scrollIntoView({ block: "start" });
    });
  }, []);

  const show = useCallback((i: number) => {
    setIndex(i);
    setSummary(false);
    setPerson(cases[i].as);
    focusArticle();
  }, [focusArticle]);

  useEffect(() => {
    const navigate = () => show(route());
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, [show]);

  function select(i: number) {
    const hash = "#" + cases[i].slug;
    if (location.hash === hash) show(i);
    else location.hash = hash;
  }

  function reset(all: boolean) {
    setSummary(false);
    setBook(all ? fresh() : { ...book, [current.id]: fresh()[current.id] });
    setResets(n => n + 1);
    select(all ? 0 : index);
  }

  function finish() {
    setSummary(true);
    focusArticle();
  }

  // Move focus into the updated exercise only when the control disappeared.
  // Inputs and persistent role buttons keep their natural keyboard focus.
  function recoverFocus() {
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) article.current?.querySelector<HTMLElement>("[data-goal]")?.focus();
    });
  }
  const seat = { person, switchTo: (who: Person) => { setPerson(who); recoverFocus(); } };
  const latest = entry.entries.at(-1);
  const hiddenPeer = current.id === "PEER" && person === "Eli";
  const message = !latest || hiddenPeer ? "" : latest.by + " · " + latest.title;
  const progress = done + " of " + cases.length + " complete";
  return <>
    <header><div className="wrap top">
      <div className="brand"><svg viewBox="0 0 32 32" aria-hidden><circle cx="16" cy="16" r="16" fill="#00665b"/>
        <path d="M22 10a8 8 0 1 0 0 12" fill="none" stroke="#f7f7ec" strokeWidth="3.2" strokeLinecap="round"/>
        <circle cx="21" cy="16" r="3.3" fill="#aee0bd"/></svg>Corgtex</div>
      <span className="offline">Offline demo</span>
      <button className="plain all" onClick={() => reset(true)}><RotateCcw/>Start over</button>
    </div></header>
    <main className="wrap">
      <div className="intro">
        <div><div className="kicker">Fieldnote Studio &nbsp; / &nbsp; March 2027</div>
        <h1>A week at Fieldnote</h1>
        <p>Switch members to try five team decisions. Finish the week to print your shared handoff.</p></div>
        <Artwork/>
      </div>
      <div className="layout">
        <div className="journey">
          <div className="progress">
            <h3>Explore the week</h3><span data-progress={done}>{progress}</span>
            <div className="track" aria-hidden>{cases.map(({ id }, i) => <i key={id} data-checked={guides[i].done}/>)}</div>
          </div>
          <nav aria-label="Fictional cases">
            {cases.map(({ id, title, kind, icon: Icon, slug }, i) => <a key={id} aria-current={!summary && index === i ? "page" : undefined}
              data-case={id} href={"#" + slug} onClick={event => {
                if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && location.hash === "#" + slug) {
                  event.preventDefault();
                  show(i);
                }
              }}>
              <Icon/><span>{title}<small>{kind}</small></span>
              {guides[i].done ? <><Check/><span className="screenReader">Completed</span></> : !summary && index === i && <ChevronRight/>}
            </a>)}
            <p className="hint">Fictional people and independent clocks. Reloading resets your decisions. Links open fresh cases.</p>
          </nav>
          <label className="mobile">
            <select aria-label="Choose a case" value={summary ? "week" : index} onChange={event =>
              event.target.value === "week" ? finish() : select(Number(event.target.value))}>
              {cases.map(({ title }, i) => <option key={i} value={i}>{i + 1}. {title}{guides[i].done ? " · Done" : ""}</option>)}
              {allDone && <option value="week">Team handoff</option>}
            </select>
          </label>
        </div>
        <article ref={article} key={current.id + resets} tabIndex={-1}
          aria-label={summary ? "Week complete" : current.title} data-case-slug={summary ? undefined : current.slug}>
          {summary ? <Summary book={book} select={select} restart={() => reset(true)}/> : <>
            <div className="ribbon">
              <div className="chapter"><span>{String(index + 1).padStart(2, "0")}</span>{current.kind}</div>
              <div className="roles" role="group" aria-label="View as member">
                <span>View as</span>
                {seats.map(name => <button key={name} data-person={name} aria-pressed={person === name}
                  onClick={() => setPerson(name)}><i aria-hidden>{name[0]}</i>{name}</button>)}
              </div>
            </div>
            <div className="goal" tabIndex={-1} data-goal data-done={goal.done}>
              <div role="status" aria-atomic="true">
                <span className="screenReader">{person} · {message} · {progress}. </span>
                <strong>{goal.done ? "Case complete" : goal.retry ? "Try again" : "Your next step"}</strong>
                <p>{goal.text}</p>
              </div>
              {goal.done && <button className="main" data-continue onClick={allDone ? finish : () => select(nextIndex)}>
                {allDone ? "View team handoff" : cases[nextIndex].title}<ArrowRight/>
              </button>}
              {goal.retry && <button onClick={() => reset(false)}>Try this case again</button>}
            </div>
            {current.id === "PEER"
              ? <PeerCase {...seat} peer={book.PEER} set={newPeer => { setBook({ ...book, PEER: newPeer }); recoverFocus(); }}/>
              : <PracticeCase {...seat} practice={book[current.id]} set={next => {
                setBook({ ...book, [current.id]: next });
                recoverFocus();
              }}/>}
            <div className="bottom">
              <button className="plain" onClick={() => reset(false)}><RotateCcw/>Reset case</button>
              <button className="plain" onClick={() => window.print()}><Printer/>Print handoff</button>
              {nextIndex !== index && <button className="next plain" onClick={allDone ? finish : () => select(nextIndex)}>
                {allDone ? "Finish week" : goal.done ? "Next case" : "Skip for now"}<ArrowRight/>
              </button>}
            </div>
          </>}
        </article>
      </div>
      <footer>Fictional walkthrough · No real sign-ins, messages, purchases or saved changes. Each case starts on 8 March 2027.</footer>
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App/>);
