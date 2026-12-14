import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ChevronDown } from "lucide-react";
import { practiceActions, practiceOutcome, previewRule } from "../../packages/domain/src/practice-preview";
import type { PracticeRule } from "../../packages/domain/src/practice-types";
import { guideFor, handoffFor } from "./guide";
import {
  applyMove, asDate, choiceNames, context, euros, firstSlot, labels, offer, openCase, peerReply,
  type Entry, type Move, type Peer, type PeerPhase, type Person, type Practice,
} from "./simulation";

const cases = [
  { title: "Friday review", id: "PEER", slug: "friday-review" },
  { title: "Repair desk", id: "SHIFT", slug: "repair-desk" },
  { title: "Team calendar", id: "ADVICE", slug: "team-calendar" },
  { title: "Collection hours", id: "CONSENT", slug: "collection-hours" },
  { title: "Tool library", id: "BALLOT", slug: "tool-library" },
] as const;

function fresh() {
  return {
    PEER: offer(), SHIFT: openCase("SHIFT"), ADVICE: openCase("ADVICE"),
    CONSENT: openCase("CONSENT"), BALLOT: openCase("BALLOT"),
  };
}

type Book = ReturnType<typeof fresh>;
type Send = (person: Person, step: Move) => void;

function Decision({ who, title, note, children }: {
  who?: Person; title: string; note: string; children: ReactNode;
}) {
  return <section className="decision" data-goal data-person={who}>
    <div id="actor" className="eyebrow">{who ? "You’re " + who : "Outcome"}</div>
    <h1 id="question">{title}</h1>
    <p id="note">{note}</p>
    <div className="actions">{children}</div>
  </section>;
}

function Sheet({ title, sub, children, caption }: {
  title: string; sub: string; children: ReactNode; caption?: string;
}) {
  return <section className="sheet" data-handoff aria-label={title}>
    <div className="sheet-head"><h2>{title}</h2><span>{sub}</span></div>
    {children}
    {caption && <p className="caption">{caption}</p>}
  </section>;
}

function DateRow({ date, weekday, event, description, vacant }: {
  date: number; weekday: string; event: string; description: string; vacant?: boolean;
}) {
  return <div className={vacant ? "date vacant" : "date"}>
    <div><span>{weekday}</span><strong>{date}</strong></div>
    <div><h3>{event}</h3>{description && <p>{description}</p>}</div>
  </div>;
}

function Calendar({ peer }: { peer: Peer }) {
  const agreed = peer.phase === "ACCEPT";
  return <Sheet title="Team calendar" sub="March 2027"
    caption={agreed ? "The team sees the agreed time. Earlier replies stay private." : "Offers stay private until both people agree."}>
    <DateRow date={10} weekday="Wednesday" event="Draft handoff" description="Ari · 10:00–12:00 UTC"/>
    <DateRow date={12} weekday="Friday" event={agreed ? "Proposal review" : "No Friday review"}
      description={agreed ? "Ari · " + peer.slot : ""} vacant={!agreed}/>
  </Sheet>;
}

function Review({ peer, reply, next }: {
  peer: Peer; reply: (person: Person, step: Exclude<PeerPhase, "OFFER">) => void; next: ReactNode;
}) {
  const [others, setOthers] = useState(false);
  const recipient = peer.by === "Ari" ? "Bee" : "Ari";
  const first = peer.phase === "OFFER";
  const agreed = peer.phase === "ACCEPT";
  const counter = <button className={first ? "primary" : undefined} onClick={() => reply(recipient, "COUNTER")}>
    {peer.slot === firstSlot ? "Suggest noon" : "Suggest 10:00"}
  </button>;
  const accept = <button className={first ? undefined : "primary"} onClick={() => reply(recipient, "ACCEPT")}>Accept</button>;

  if (guideFor(peer).done) return <Decision title={agreed ? "Friday is confirmed." : "Wednesday still stands."}
    note={agreed ? "Ari owns the review. The team can now plan around both days." :
      (peer.phase === "WITHDRAW" ? peer.by + " withdrew the offer." : peer.by + " declined the review.") +
      " The draft handoff stays in place and nobody owes a Friday review."}>{next}</Decision>;

  return <Decision who={recipient}
    title={first ? "Can Friday’s review wait until noon?" : "Does the new time work?"}
    note={first ? "Ari offered to review the proposal at 10:00 on Friday. You need two more hours to finish the draft." :
      peer.by + " suggested " + peer.slot + " on Friday. If you accept, Ari’s review goes on the team calendar."}>
    {first ? counter : accept}
    <button aria-expanded={others} onClick={() => setOthers(!others)}>Other replies</button>
    {others && <div className="alternatives">{first ? accept : counter}
      <button onClick={() => reply(recipient, "DECLINE")}>Decline</button>
    </div>}
  </Decision>;
}

function Shift({ practice, send, next }: { practice: Practice; send: Send; next: ReactNode }) {
  const { state, now, acted } = practice;
  const owner = state.ownerId;
  const volunteer = state.passed.includes("Bee") && !state.passed.includes("Eli") ? "Eli" : "Bee";
  const canPass = practiceActions(state, context(volunteer, now)).includes("PASS");
  if (owner) return <Decision title="Saturday is covered."
    note={owner + " covers the repair desk for one morning. Only " + owner + " can release this shift."}>
    {next}<button onClick={() => send(owner as Person, { kind: "RELEASE" })}>Release shift</button>
  </Decision>;
  const claim = <button className={acted ? undefined : "primary"}
    onClick={() => send(volunteer, { kind: "CLAIM" })}>Take shift</button>;
  if (acted) return <Decision title="The shift is open again."
    note={"The desk will stay closed unless a volunteer takes over. " + volunteer + " can still claim it."}>
    {next}{claim}
  </Decision>;
  return <Decision who={volunteer} title="Can you open the repair desk?"
    note={state.passed.length === 2 ? "Both volunteers passed. Either can still take the shift before Saturday." :
      (state.passed.length ? "Bee passed. " : "") + "The workshop needs one trained volunteer on Saturday from 09:00 to noon. Taking this shift covers just this week."}>
    {claim}{canPass && <button onClick={() => send(volunteer, { kind: "PASS" })}>Pass</button>}
  </Decision>;
}

function Quote({ practice, send }: { practice: Practice; send: Send }) {
  const { state } = practice;
  const amount = state.amountCents;
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const price = useRef<HTMLInputElement>(null);
  const renewal = useRef<HTMLInputElement>(null);

  // The /try sandbox forbids form submissions. Keep both button and keyboard
  // entry local to the exercise, including in the downloadable copy.
  function submitQuote() {
    if (!price.current || !renewal.current) return;
    const value = price.current.value.trim().replace(",", ".");
    const valid = /^\d+(?:\.\d{1,2})?$/.test(value);
    setInvalid(!valid);
    if (valid) send("Ari", { kind: "QUOTE", recurring: renewal.current.checked,
      amountCents: Math.round(Number(value) * 100), evidence: "Supplier estimate for a one-month trial." });
  }

  if (amount === undefined || editing) return <Decision who="Ari"
    title={editing ? "What’s the new quote?" : "Can we try a scheduling tool?"}
    note={editing ? "Changing the quote means asking Bee for fresh advice." :
      "You can spend up to €300 on a one-month trial after asking Bee for advice. The budget covers one payment."}>
    <div className="quote" role="group" aria-label="Supplier quote">
      <div className="fields">
        <label>One-time quote (€)
          <input ref={price} name="amount" type="text" inputMode="decimal" maxLength={10}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitQuote();
              }
            }}
            defaultValue={amount === undefined ? "270" : String(amount / 100)} onChange={() => setInvalid(false)}/>
        </label>
        <label className="check"><input ref={renewal} name="renewal" type="checkbox"/>Renews automatically</label>
      </div>
      {invalid && <p role="alert">Enter an amount with up to two decimal places.</p>}
      <button type="button" className="primary" onClick={submitQuote}>Submit quote</button>
      {editing && <button type="button" onClick={() => { setInvalid(false); setEditing(false); focusDecision(); }}>Cancel</button>}
    </div>
  </Decision>;
  const change = <button onClick={() => { setEditing(true); focusDecision(); }}>Change quote</button>;
  if (!state.advice.Bee) return <Decision who="Bee" title="What should Ari check?"
    note={"Ari wants to spend " + euros(amount) + ". You want to make sure the team can cancel and take its data with it."}>
    <button className="primary" onClick={() => send("Bee", { kind: "ADVISE",
      evidence: "Confirm cancellation and export our data before the trial ends." })}>Give advice</button>
  </Decision>;
  return <Decision who="Ari" title="Go ahead with the trial?"
    note="Bee asked about cancellation and data export. The supplier confirmed both and agreed to a single payment.">
    <button className="primary" onClick={() => send("Ari", { kind: "DECIDE",
      evidence: "The supplier confirmed a one-time payment, cancellation and export access." })}>Approve {euros(amount)}</button>
    {change}
  </Decision>;
}

function Consent({ practice: { state }, send }: { practice: Practice; send: Send }) {
  if (state.phase === "ACTIVE") return <Decision title="The trial is running."
    note="The new hours apply for four weeks. Move the clock forward to see what happens when the agreement runs out.">
    <button className="primary" onClick={() => send("Ari", { kind: "ADVANCE" })}>Jump to expiry</button>
  </Decision>;
  if (state.revision === 1) return <Decision who="Ari" title="Can everyone still pick up an order?"
    note="You proposed moving pickup to 18:00. Eli pointed out that the last accessible bus leaves at 17:45. An earlier start would keep pickup open to everyone.">
    <button className="primary" onClick={() => send("Ari", {
      kind: "REVISE", terms: "Open from 17:00 to 18:30 UTC for four weeks. Check staffing after two weeks.",
      evidence: "An early option preserves access to the bus.",
    })}>Offer 17:00–18:30 UTC</button>
  </Decision>;
  const missing = state.eligibleIds.find(id => !state.decisions[id]) as Person | undefined;
  if (missing) {
    const evidence = missing === "Bee" ? "We can staff both ends of this window." : "The 17:00 start leaves time to catch the last bus.";
    return <Decision who={missing} title={missing === "Bee" ? "Can the team cover the full window?" : "Will the earlier start work?"}
      note={missing === "Bee" ? "The team can staff the full window. Both you and Eli need to agree to the revised hours." :
        "Bee confirmed staffing. Starting at 17:00 gives people enough time to catch the bus."}>
      <button className="primary" onClick={() => send(missing, { kind: "RESPOND", choice: "YES", evidence })}>Consent as {missing}</button>
    </Decision>;
  }
  return <Decision who="Ari" title="Try the new hours for four weeks?"
    note="Bee and Eli agreed to the revised window. At the end of the trial, the regular time returns automatically.">
    <button className="primary" onClick={() => send("Ari", { kind: "DECIDE",
      evidence: "Both delegates consented to the revised hours for the trial only." })}>Start trial</button>
  </Decision>;
}

function Ballot({ practice: { state }, send }: { practice: Practice; send: Send }) {
  const [revisit, setRevisit] = useState(false);
  const passed = practiceOutcome(state) === "MET";
  if (revisit) return <Decision who="Eli" title="Does the new entrance help?"
    note="Imagine the council opens a step-free side entrance. You’ve checked the route yourself and can now change your vote.">
    <button className="primary" onClick={() => send("Eli", { kind: "RESPOND", choice: "YES",
      evidence: "I checked the newly opened step-free side entrance." })}>Vote yes</button>
    <button onClick={() => { setRevisit(false); focusDecision(); }}>Keep the block</button>
  </Decision>;
  return <Decision who="Ari" title="Can the library use the east room?"
    note={passed ? "Eli confirmed step-free access and changed the vote. The proposal now meets the council’s rule." :
      "Three people voted yes. Eli blocked the proposal because the room has no step-free entrance. Under the council’s rule, one block stops approval."}>
    <button className="primary" onClick={() => send("Ari", { kind: "DECIDE", evidence: passed ?
      "The council accepted the location after access was confirmed." : "Eli’s objection prevents approval under the adopted rule." })}>
      {passed ? "Record approval" : "Record rejection"}
    </button>
    {!passed && <button onClick={() => { setRevisit(true); focusDecision(); }}>Check new access</button>}
  </Decision>;
}

function RecordSheet({ practice }: { practice: Practice }) {
  const { state } = practice;
  const { method, phase, ownerId, amountCents, decisions } = state;
  const active = phase === "ACTIVE";
  const ended = !active && phase !== "OPEN";
  const status = labels[phase];
  const caption = ended ? state.fallback : undefined;
  if (method === "SHIFT") return <Sheet title="Repair desk" sub="March 2027"
    caption={caption ?? (ownerId ? "The regular roster resumes after Saturday." : "Without a volunteer, the desk stays closed.")}>
    <DateRow date={13} weekday="Saturday" event={ownerId ? ownerId + " covers the desk" : ended ? status : "Unfilled"}
      description="09:00–12:00 UTC" vacant={!ownerId}/>
  </Sheet>;
  if (method === "ADVICE") return <Sheet title="Trial budget" sub={status}
    caption={caption ?? (active ? "Approved once. No money has moved." : "The current calendar stays in use until Ari decides.")}>
    <dl>
      <div><dt>One-time limit</dt><dd>€300</dd></div>
      <div><dt>Supplier quote</dt><dd>{amountCents === undefined ? "Awaiting quote" : euros(amountCents)}</dd></div>
      <div><dt>Advice from Bee</dt><dd>{state.advice.Bee ? "Received" : "Pending"}</dd></div>
    </dl>
  </Sheet>;
  const vote = method === "BALLOT";
  return <Sheet title={vote ? "Council vote" : "Pickup hours"} sub={status}
    caption={caption ?? (vote ? "All five must reply. At least 75% must vote yes or abstain, with no blocks." :
      active ? "Regular pickup returns on 5 April." : "Pickup stays at 17:00 until both delegates agree and Ari starts the trial.")}>
    <dl>
      {!vote && <div><dt>{active ? "Trial" : ended ? "Regular pickup" : "Proposal"}</dt>
        <dd>{ended ? "17:00" : state.revision === 1 ? "18:00" : "17:00–18:30"} UTC</dd></div>}
      {state.eligibleIds.map(id => <div key={id}><dt>{id}</dt>
        <dd data-choice={decisions[id]}>{choiceNames[decisions[id]] ?? "Pending"}</dd></div>)}
    </dl>
  </Sheet>;
}

function PracticeDecision({ practice, send, next, reset }: {
  practice: Practice; send: Send; next: ReactNode; reset: () => void;
}) {
  const { state } = practice;
  const { method, phase } = state;
  if (phase === "EXPIRED" || phase === "STOPPED") {
    const retry = guideFor(practice).retry;
    return <Decision title={phase === "STOPPED" ? "Ari ended the arrangement." :
      method === "CONSENT" && !retry ? "Regular pickup is back." : "The agreement expired."}
      note={retry ? "The deadline passed before anyone acted. Try again to see how a decision changes the outcome." :
        method === "CONSENT" ? "The trial didn’t become permanent. Extending the hours requires fresh consent." :
        "The team is back to its usual arrangement. The original decision stays in the record."}>
      {retry ? <button className="primary" onClick={reset}>Try this case again</button> : next}
    </Decision>;
  }
  if (method === "SHIFT") return <Shift practice={practice} send={send} next={next}/>;
  if (method === "CONSENT") return <Consent practice={practice} send={send}/>;
  if (method === "ADVICE") return phase === "ACTIVE" ?
    <Decision title="The trial is approved." note={"After hearing Bee’s advice, Ari agreed to pay " +
      euros(state.amountCents!) + " for a single month. Renewing would need another decision."}>{next}</Decision> :
    <Quote practice={practice} send={send}/>;
  return phase === "OPEN" ? <Ballot practice={practice} send={send}/> :
    phase === "DECLINED" ? <Decision title="The library stays put."
      note="Eli’s objection stands. The council needs an accessible room before it can move the lending desk.">{next}</Decision> :
    <Decision title="The east room can open."
      note="The council agreed to one lending day per month after Eli verified the accessible entrance.">{next}</Decision>;
}

function RuleComparison({ practice: { state } }: { practice: Practice }) {
  const [rule, setRule] = useState<PracticeRule>("NO_BLOCK");
  const result = previewRule(rule, state.eligibleIds.map(id => state.decisions[id] ?? null));
  return <div className="compare">
    <label>Compare a rule
      <span className="select"><select value={rule} onChange={event => setRule(event.target.value as PracticeRule)}>
        <option value="NO_BLOCK">75% and no blocks</option>
        <option value="MAJORITY">Majority of all seats</option>
        <option value="ALL_RESPOND">More yes than no, all respond</option>
      </select><ChevronDown aria-hidden size={16}/></span>
    </label>
    <p data-preview={result} role="status">
      {result === "REVIEW" ? "Review required. This rule doesn’t account for a block." :
        result === "MET" ? "The vote meets this threshold." : "The block prevents approval."} The council’s adopted rule stays in place.
    </p>
  </div>;
}

function History({ entries }: { entries: Entry[] }) {
  return <section className="history"><h2>Decision history</h2>
    <ol>{entries.map(({ by, title, detail }, i) => <li key={i}><b>{by} · {title}</b><p>{detail}</p></li>)}</ol>
  </section>;
}

function Summary({ book, restart }: { book: Book; restart: () => void }) {
  return <section className="week" data-week>
    <div className="eyebrow">Fieldnote Studio</div>
    <h1 id="question">Team handoff</h1>
    <p id="note">What the team can count on at the end of each decision.</p>
    <ol>{cases.map(({ id, title }) => {
      const item = book[id];
      return <li key={id}>
        <h2>{title}</h2>
        <div><p>{handoffFor(item)}</p>{"state" in item && <small>{item.state.source}</small>}</div>
      </li>;
    })}</ol>
    <div className="actions">
      <button className="primary" onClick={() => window.print()}>Print the week</button>
      <button onClick={restart}>Try a new week</button>
    </div>
  </section>;
}

function route() {
  return Math.max(0, cases.findIndex(c => location.hash === "#" + c.slug));
}

function focusDecision() {
  requestAnimationFrame(() => {
    document.querySelector("article")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
}

function App() {
  const [book, setBook] = useState(fresh);
  const [index, setIndex] = useState(route);
  const [summary, setSummary] = useState(false);
  const [resets, setResets] = useState(0);
  const [error, setError] = useState("");
  const current = cases[index];
  const entry = book[current.id];
  const guides = cases.map(c => guideFor(book[c.id]));
  const done = guides.filter(g => g.done).length;
  const allDone = done === cases.length;
  let nextIndex = (index + 1) % cases.length;
  while (!allDone && guides[nextIndex].done) nextIndex = (nextIndex + 1) % cases.length;
  const practice = "state" in entry ? entry : undefined;
  const phase = practice?.state.phase ?? book.PEER.phase;

  useEffect(() => {
    const navigate = () => {
      setIndex(route());
      setSummary(false);
      setError("");
      focusDecision();
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);

  function select(i: number) {
    if (i === index) {
      setSummary(false);
      setError("");
      focusDecision();
    } else {
      location.hash = cases[i].slug;
    }
  }

  function reset(all = false) {
    const start = fresh();
    setBook(all ? start : { ...book, [current.id]: start[current.id] });
    setResets(n => n + 1);
    select(all ? 0 : index);
  }

  function update(changes: Partial<Book>) {
    setBook({ ...book, ...changes });
    setError("");
    focusDecision();
  }

  const send: Send = (person, step) => {
    if (!practice || current.id === "PEER") return;
    try {
      update({ [current.id]: applyMove(practice, person, step) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record this step.");
    }
  };
  const reply = (by: Person, action: Exclude<PeerPhase, "OFFER">) =>
    update({ PEER: peerReply(book.PEER, by, action) });
  const finish = () => { setSummary(true); focusDecision(); };
  const next = <button className="primary" data-continue onClick={allDone ? finish : () => select(nextIndex)}>
    {allDone ? "View team handoff" : "Next · " + cases[nextIndex].title}
  </button>;
  const version = [index, entry.entries.length, resets].join("-");
  const canStop = practice && practiceActions(practice.state, context("Ari", practice.now)).includes("STOP");

  return <>
    <header><div className="wrap top">
      <div className="brand">Corgtex</div><span className="demo">Interactive demo</span>
      <div className="picker">
        <span className="select">
          <select aria-label="Choose a case" value={summary ? "week" : index} onChange={event =>
            event.target.value === "week" ? finish() : select(Number(event.target.value))}>
            {cases.map(({ title }, i) => <option key={i} value={i}>{title}{guides[i].done ? " · Done" : ""}</option>)}
            {allDone && <option value="week">Team handoff</option>}
          </select><ChevronDown size={18} aria-hidden/>
        </span>
      </div>
    </div></header>
    <main className="wrap">
      <article tabIndex={-1} aria-labelledby={summary ? "question" : "actor question"} aria-describedby="note"
        data-case-slug={summary ? undefined : current.slug}>
        {summary ? <Summary book={book} restart={() => reset(true)}/> : <div key={version} data-state={phase}>
          <div className="spread">
            <div className="prompt" onChange={() => setError("")} onClickCapture={() => setError("")}>
              {practice ? <PracticeDecision practice={practice} send={send} next={next} reset={() => reset()}/> :
                <Review peer={book.PEER} reply={reply} next={next}/>}
              {error && <p role="alert">{error}</p>}
            </div>
            <div className="record" aria-live="polite">{practice ? <RecordSheet practice={practice}/> : <Calendar peer={book.PEER}/>}</div>
          </div>
          <div className="bottom">
            <div className="progress" data-progress={done}>
              <div className="marks" aria-hidden>{guides.map((g, i) =>
                <span key={i} className={g.done ? "done" : i === index ? "current" : undefined}/>)}</div>
              <span>{done} of 5 complete</span>
            </div>
            <details data-options>
              <summary>Details &amp; options <ChevronDown size={16} aria-hidden/></summary>
              <div className="extra">
                <div>
                  <h2>{practice ? "Working agreement" : "Private conversation"}</h2>
                  {practice ? <>
                    <p>{practice.state.source}</p>
                    <p>{practice.state.terms}</p>
                    <p>Ends {asDate(practice.state.endsAt)}. {practice.state.fallback}</p>
                    {current.id === "BALLOT" && <RuleComparison practice={practice}/>}
                  </> : <p>Only Ari and Bee see the offers. Their team sees the final agreement. The person who accepts appears as its author.</p>}
                </div>
                <History entries={entry.entries}/>
              </div>
              <div className="tools">
                {!practice && !guides[index].done && <button onClick={() => reply(book.PEER.by, "WITHDRAW")}>Withdraw offer</button>}
                {canStop && <>
                  {!(current.id === "CONSENT" && phase === "ACTIVE") &&
                    <button onClick={() => send("Ari", { kind: "ADVANCE" })}>Jump to expiry</button>}
                  <button onClick={() => send("Ari", { kind: "STOP", evidence: "Ari ended this arrangement after review." })}>End early</button>
                </>}
                <button onClick={() => window.print()}>Print handoff</button>
                <button onClick={() => reset()}>Reset case</button>
                <button onClick={() => reset(true)}>Start over</button>
              </div>
            </details>
          </div>
          <div className="printed">
            <p>{handoffFor(entry)}</p>
            {practice && <><p>{practice.state.source}</p><History entries={practice.entries}/></>}
          </div>
        </div>}
      </article>
      <footer>Fieldnote Studio is a fictional team. Your choices stay in this tab until you reload.</footer>
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App/>);
