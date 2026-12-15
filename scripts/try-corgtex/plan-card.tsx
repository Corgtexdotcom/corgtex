import { useState, type ReactNode } from "react";
import { ReplyChoices } from "../../apps/web/components/ReplyChoices";
import { Decision, Sheet, focusDecision } from "./card";
import { exchange, replies, savePlan, toggleDone, type Plan, type Reply } from "./plan";

type Step = Reply | "update";
type Question = Exclude<Reply, "call" | "other">;

export function followUp(reply?: Reply): Question {
  if (reply === "call") return "approval";
  if (!reply || reply === "owner") return "details";
  return "owner";
}

// The question, free reply and team note stay separate, including across skipped cards.
export function useDraft() {
  const [step, setStep] = useState<Step | null>("details");
  const [previous, setPrevious] = useState<Reply>();
  const [messages, setMessages] = useState<Partial<Record<Step, string>>>({});
  function reset() {
    setStep("details");
    setPrevious(undefined);
    setMessages({});
  }
  function open(value: Step | null) {
    setStep(value);
    focusDecision();
  }
  return { step, setStep, messages, setMessages, previous, setPrevious, reset, open };
}

export function PlanCard({ plan, draft, change, next }: {
  plan: Plan; draft: ReturnType<typeof useDraft>; change: (value: Plan) => void; next: ReactNode;
}) {
  const { step, messages } = draft;
  const reply = plan.lastReply;
  if (plan.done) return <Decision title="Launch plan complete" note={plan.update}>
    {next}<button onClick={() => change(toggleDone(plan))}>Reopen task</button>
  </Decision>;

  if (step === null) return <Decision who="Bee" title="Is the plan ready?" note={"Saved for the team · " + plan.update}>
    <button className="primary" onClick={event => { if (event.detail <= 1) change(toggleDone(plan)); }}>Mark done</button>
    <button onClick={() => draft.open("update")}>Edit update</button>
  </Decision>;

  const updating = step === "update";
  const question = followUp(reply);
  const proposal = reply && replies[reply].plan;
  const text = messages[step] ?? (updating ? plan.update || proposal || "" : replies[step].suggestion);
  function write(key: Step, value: string) {
    draft.setMessages({ ...messages, [key]: value });
  }
  function option(key: Question | "call") {
    return { value: key, label: messages[key] ?? replies[key].suggestion,
      recommended: key === question && messages[key] === undefined && key !== "owner" ? "Recommended" : undefined,
      editLabel: key === "call" ? "Call proposal" : "Question for Ari",
      onEdit: (value: string) => write(key, value) };
  }
  function confirm() {
    if (!step || !text.trim()) return;
    draft.setPrevious(undefined);
    draft.setMessages({ ...messages, [step]: undefined });
    if (step === "update") {
      change(savePlan(plan, text));
      draft.setStep(null);
    } else {
      change(exchange(plan, step, text));
      draft.setStep(replies[step].plan ? "update" : followUp(step));
    }
  }

  return <section className="decision plan" data-goal data-person="Bee">
    <div className="eyebrow" id="actor">Bee · Client delivery</div>
    <h1 id="question">{updating ? "Update the launch plan" : "Is Northstar ready to migrate?"}</h1>
    <div id="note">
      {reply ? <p className="source" data-conversation><strong>Ari · example reply</strong>
        {replies[reply].example}</p> :
        <p className="source">Friday’s launch needs client approval and a tested backup. Ari owns the CRM migration.</p>}
    </div>
    <div className="composer" data-step={step}>
      {updating ? <label className="team-note">Team update
        <textarea aria-label="Team update" rows={3} maxLength={500} value={text} autoComplete="off"
          placeholder="What should the team know?" onChange={e => write("update", e.target.value)}/>
      </label> : <ReplyChoices name="reply" label="Reply to Ari" options={[option(question), option("call")]}
        value={step} onSelect={key => draft.setStep(key === "call" || key === "other" ? key : question)}
        otherLabel="Other" otherName="other" placeholder="Type your reply…" text={messages.other ?? ""}
        onText={value => write("other", value)} maxLength={500}/>}
      <div className="actions">
        <button className="primary" disabled={!text.trim()} onClick={event => {
          if (event.detail <= 1) confirm();
        }}>{updating ? "Save update" : "Ask Ari"}</button>
        {updating ? <button type="button" data-follow-up onClick={() => draft.open(draft.previous ?? question)}>
          {reply ? "Ask a follow-up" : "Back to question"}</button> :
          <button type="button" data-edit-update onClick={() => {
            draft.setPrevious(step);
            draft.open("update");
          }}>Update task</button>}
      </div>
      {plan.update && <button onClick={() => draft.open(null)}>Back to saved plan</button>}
    </div>
  </section>;
}

export function PlanSheet({ plan }: { plan: Plan }) {
  return <Sheet title="CRM migration" sub={plan.done ? "Done" : plan.update ? "In progress" : "Open"}>
    <dl>
      <div><dt>Client</dt><dd>Northstar</dd></div>
      <div><dt>Assigned to</dt><dd>Bee</dd></div>
      <div><dt>Due</dt><dd>Friday 12 March</dd></div>
    </dl>
    {plan.update && <div className="caption plan-note"><strong>Team update</strong><p>{plan.update}</p></div>}
  </Sheet>;
}
