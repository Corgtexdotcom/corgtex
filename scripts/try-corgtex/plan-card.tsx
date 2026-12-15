import { useRef, useState, type ReactNode } from "react";
import { ArrowRight, PencilLine, Sparkles } from "lucide-react";
import { Decision, Sheet, focusDecision } from "./card";
import { exchange, replies, savePlan, toggleDone, type Plan, type Reply } from "./plan";

type Step = Reply | "update";

type Prompt = Exclude<Reply, "custom">;

export function followUp(reply?: Reply): Prompt {
  if (!reply) return "details";
  if (reply === "access") return "space";
  if (reply === "space" || reply === "layout") return "setup";
  return "layout";
}

// Each alternative keeps its own wording, even when moving between cards.
export function useDraft() {
  const [step, setStep] = useState<Step | null>("details");
  const previous = useRef<Reply | undefined>(undefined);
  const [messages, setMessages] = useState<Partial<Record<Step, string>>>({});
  function reset() {
    previous.current = undefined;
    setStep("details");
    setMessages({});
  }
  function open(value: Step | null) {
    setStep(value);
    focusDecision();
  }
  return { step, setStep, messages, setMessages, previous, reset, open };
}

export function PlanCard({ plan, draft, change, next }: {
  plan: Plan; draft: ReturnType<typeof useDraft>; change: (value: Plan) => void; next: ReactNode;
}) {
  const { step, messages, previous } = draft;
  const editor = useRef<HTMLTextAreaElement>(null);
  const reply = plan.lastReply?.kind;
  if (plan.done) return <Decision title="The room plan is ready."
    note="The team can use your update. Covering the shift is a separate decision.">
    {next}<button onClick={() => change(toggleDone(plan))}>Reopen task</button>
  </Decision>;

  if (step === null) return <Decision who="Bee" title={reply === "access" ? "Have you checked the space?" : "Ready for Saturday?"}
    note={"Saved for the team · " + plan.update}>
    <button className="primary" onClick={event => { if (event.detail <= 1) change(toggleDone(plan)); }}>Mark done</button>
    <button onClick={() => draft.open("update")}>Edit update</button>
  </Decision>;

  const updating = step === "update";
  const choices: Prompt[] = reply ? [followUp(reply), "call"] : ["details", "access", "call"];
  const proposal = reply && replies[reply].plan;
  const text = messages[step] ?? (updating ? plan.update || proposal || "" : replies[step].suggestion);
  function switchEditor() {
    if (step && step !== "update") previous.current = step;
    draft.setStep(updating ? previous.current ?? choices[0] : "update");
    editor.current?.focus();
  }
  function confirm() {
    if (!step || !text.trim()) return;
    previous.current = undefined;
    draft.setMessages({ ...messages, [step]: undefined });
    if (step === "update") {
      change(savePlan(plan, text));
      draft.setStep(null);
    } else {
      change(exchange(plan, step, text));
      draft.setStep(step === "access" ? "space" : "update");
    }
  }
  return <section className="decision plan" data-goal data-person="Bee">
    <div className="eyebrow" id="actor">You’re Bee <span className="byline">Due Fri, 12 Mar</span></div>
    <h1 id="question">Plan Saturday’s repair desk</h1>
    <div id="note">
      {reply ? <p className="source" data-conversation><strong>Ari · example reply</strong>
        {replies[reply].example}</p> :
        <p className="source">The lobby or Room 2? Ari can check which has step-free access and space for two benches.</p>}
    </div>
    <div className="composer" data-step={step}>
      {reply === "access" && <p id="cue">Bench space is still unconfirmed.</p>}
      <div className="draft">
        <div className="draft-head">
          {text && messages[step] === undefined && !(updating && plan.update) && <Sparkles size={16} aria-hidden/>}
          {updating ? "Team update" : "Draft for Ari"}
          {!updating && <button type="button" data-reply="custom" aria-pressed={step === "custom"} onClick={() => {
            draft.setStep("custom");
            editor.current?.focus();
          }}><PencilLine size={15} aria-hidden/>Write my own</button>}
        </div>
        <textarea ref={editor} aria-label={updating ? "Team update" : "Message to Ari"} rows={3} maxLength={500}
          aria-describedby={reply === "access" ? "cue effect" : "effect"} value={text} autoComplete="off"
          placeholder={updating ? "Which room should the team use, and why?" : "What would you like to ask?"}
          onChange={e => draft.setMessages({ ...messages, [step]: e.target.value })}/>
        {!updating && <div data-replies role="group" aria-label="Suggested questions">
          {choices.map(key => <button type="button" key={key} data-reply={key} aria-pressed={step === key}
            onClick={() => draft.setStep(key)}><span>{replies[key].prompt}</span></button>)}
        </div>}
      </div>
      <div className="actions">
        <button className="primary" disabled={!text.trim()} onClick={event => {
          // The next confirmation can land under the same pointer.
          if (event.detail <= 1) confirm();
        }}>{updating ? "Save update" : "Ask Ari"}<ArrowRight size={17} aria-hidden/></button>
        {updating ? <button type="button" data-follow-up onClick={switchEditor}>{reply ? "Ask a follow-up" : "Back to question"}</button>
          : <button type="button" data-edit-update onClick={switchEditor}>Update task</button>}
      </div>
      <p id="effect" aria-live="polite">{updating ? "Adds to the handoff. The task stays open." :
        step === "call" ? "Example reply only. No call is booked." : "Demo only. Nothing is sent."}</p>
      {plan.update && <button onClick={() => draft.open(null)}>Back to saved plan</button>}
    </div>
  </section>;
}

export function PlanSheet({ plan }: { plan: Plan }) {
  return <Sheet title="Workshop brief" sub={plan.done ? "Done" : plan.update ? "In progress" : "Open"}>
    <dl>
      <div><dt>Assigned to</dt><dd>Bee</dd></div>
      <div><dt>Due</dt><dd>Friday 12 March</dd></div>
      <div><dt>Setup</dt><dd>Two repair benches</dd></div>
      <div><dt>Access</dt><dd>Step-free route</dd></div>
      <div><dt>Rooms</dt><dd>Lobby or Room 2</dd></div>
    </dl>
    {plan.update && <div className="caption plan-note"><strong>Team update</strong><p>{plan.update}</p></div>}
  </Sheet>;
}
