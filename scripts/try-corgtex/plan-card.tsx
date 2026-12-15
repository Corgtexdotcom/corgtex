import { useState, type ReactNode } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { Decision, Sheet, focusDecision } from "./card";
import { exchange, replies, savePlan, toggleDone, type Plan, type Reply } from "./plan";

type Step = Reply | "update";

function cue(step: Step, reply: Reply | undefined) {
  if (step === "call") return "Propose a time. No call is booked.";
  if (step === "custom") return "Write your own question for Ari.";
  if (step === "access") return "Check the step-free route first.";
  if (reply === "access") return "Bench space is still unconfirmed.";
  if (step === "update") return reply ? "The lobby meets both needs." : "Share what you’ve confirmed.";
  return reply ? "Check the remaining details with Ari." : "Ari can check both requirements.";
}

// Each alternative keeps its own wording, even when moving between cards.
export function useDraft() {
  const [step, setStep] = useState<Step | null>("details");
  const [messages, setMessages] = useState<Partial<Record<Step, string>>>({});
  function reset() {
    setStep("details");
    setMessages({});
  }
  function open(value: Step | null) {
    setStep(value);
    focusDecision();
  }
  return { step, setStep, messages, setMessages, reset, open };
}

export function PlanCard({ plan, draft, change, next }: {
  plan: Plan; draft: ReturnType<typeof useDraft>; change: (value: Plan) => void; next: ReactNode;
}) {
  const { step, messages } = draft;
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
  const proposal = reply && replies[reply].plan;
  const text = messages[step] ?? (updating ? plan.update || proposal || "" : replies[step].suggestion);
  function confirm() {
    if (!step || !text.trim()) return;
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
    <div className="eyebrow" id="actor">You’re Bee</div>
    <h1 id="question">Plan Saturday’s repair desk</h1>
    <div id="note">
      <p className="byline">Due Friday, 12 March</p>
      {reply ? <p className="source" data-conversation><strong>Ari · example reply</strong>
        {replies[reply].example}</p> :
        <p className="source">The lobby or Room 2? We need space for two benches and step-free access.</p>}
    </div>
    <div className="composer">
      <div className="cue" id="cue"><Sparkles size={17} aria-hidden/><span>{cue(step, reply)}</span></div>
      <div className="draft">
        <span className="select">
          <select aria-label="Next step" value={step} onChange={e => draft.setStep(e.target.value as Step)}>
            {Object.entries(replies).map(([key, option]) => {
              if ((key === "access" && reply) || (key === "space" && reply !== "access")) return null;
              return <option key={key} value={key}>{option.label}</option>;
            })}
            <option value="update">Update task</option>
          </select><ChevronDown aria-hidden size={16}/>
        </span>
        <textarea aria-label={updating ? "Team update" : "Message to Ari"} rows={3} maxLength={500}
          aria-describedby="cue effect" value={text} autoComplete="off"
          placeholder={updating ? "Which room should the team use, and why?" : "What would you like to ask?"}
          onChange={e => draft.setMessages({ ...messages, [step]: e.target.value })}/>
      </div>
      <div className="actions">
        <button className="primary" disabled={!text.trim()} onClick={event => {
          // The next confirmation can land under the same pointer.
          if (event.detail <= 1) confirm();
        }}>{updating ? "Save update" : "Ask Ari"}</button>
        <span id="effect">{updating ? "Visible in the team handoff." : "Demo only. Nothing is sent."}</span>
      </div>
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
