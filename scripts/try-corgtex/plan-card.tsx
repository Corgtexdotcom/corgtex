import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Decision, Sheet, focusDecision } from "./card";
import { exchange, replies, savePlan, toggleDone, type Plan, type Reply } from "./plan";

// Keep drafts in this tab when the task is put aside. Switching suggestions
// must not overwrite a message someone has already started to write.
export function useDraft() {
  const [editor, setEditor] = useState<"message" | "update" | null>(null);
  const [kind, setKind] = useState<Reply>("details");
  const [messages, setMessages] = useState<Partial<Record<Reply, string>>>({});
  const [note, setNote] = useState<string>();
  function reset() {
    setKind("details");
    setMessages({});
    setNote(undefined);
    setEditor(null);
  }
  function open(value: typeof editor) {
    setEditor(value);
    focusDecision();
  }
  return { editor, kind, setKind, messages, setMessages, note, setNote, reset, open };
}

export function PlanCard({ plan, draft, change, next }: {
  plan: Plan; draft: ReturnType<typeof useDraft>; change: (value: Plan) => void; next: ReactNode;
}) {
  const { editor, kind, messages, open } = draft;
  const reply = plan.lastReply;
  if (plan.done) return <Decision title="The room plan is ready."
    note="The team can now use your update. Covering the shift is a separate decision.">
    {next}<button onClick={() => change(toggleDone(plan))}>Reopen task</button>
  </Decision>;

  if (editor === "message") {
    const message = messages[kind] ?? replies[kind].suggestion;
    return <Decision who="Bee" title="What do you need from Ari?"
      note="Ask for details, suggest a call or write your own message. This demo shows a sample reply and sends nothing.">
      <div className="composer">
        <span className="select">
          <select aria-label="Type of reply" value={kind} onChange={e => draft.setKind(e.target.value as Reply)}>
            {Object.entries(replies).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
          </select><ChevronDown aria-hidden size={16}/>
        </span>
        <label>Message to Ari
          <textarea rows={3} maxLength={500} value={message} autoComplete="off"
            placeholder="What would you like to ask?"
            onChange={e => draft.setMessages({ ...messages, [kind]: e.target.value })}/>
        </label>
        <div className="actions">
          <button className="primary" disabled={!message.trim()} onClick={() => {
            change(exchange(plan, kind, message));
            draft.setMessages({ ...messages, [kind]: undefined });
            open(null);
          }}>Send to Ari</button>
          <button onClick={() => open(null)}>Back</button>
        </div>
      </div>
    </Decision>;
  }
  if (editor === "update") {
    const note = draft.note ?? (plan.update || (reply ? "Set up both benches in the lobby and keep the ramp clear." : ""));
    return <Decision who="Bee" title="What’s the plan?"
      note="Your update will appear in the team handoff. The task stays open until you mark it done.">
      <div className="composer">
        <label>Team update
          <textarea rows={4} maxLength={500} value={note} autoComplete="off"
            placeholder="Which room should the team use, and why?"
            onChange={e => draft.setNote(e.target.value)}/>
        </label>
        <div className="actions">
          <button className="primary" disabled={!note.trim()} onClick={() => {
            change(savePlan(plan, note));
            draft.setNote(undefined);
            open(null);
          }}>Save update</button>
          <button onClick={() => { draft.setNote(undefined); open(null); }}>Cancel</button>
        </div>
      </div>
    </Decision>;
  }

  const ask = <button className={reply ? undefined : "primary"} onClick={() => open("message")}>Ask Ari</button>;
  const update = <button className={reply ? "primary" : undefined} onClick={() => open("update")}>Update task</button>;
  const freshReply = reply && plan.entries.at(-1)?.by === "Ari";
  const note = freshReply ?
    (reply.kind === "call" ? "Ari suggested a time. No call is booked. " : "") +
      "The lobby fits both benches and has a ramp. Update the task so the team knows where to set up." :
    plan.update ? "Check the team update. Mark the task done when the plan is ready for Saturday." :
      "Choose a room for two repair benches. Ask Ari about step-free access. You can edit the question before sending.";
  const edit = <button className={freshReply ? "primary" : undefined} onClick={() => open("update")}>Edit update</button>;
  const done = <button className={freshReply ? undefined : "primary"} onClick={() => change(toggleDone(plan))}>Mark done</button>;
  return <Decision who="Bee" title="Plan Saturday’s repair desk" note={note}>
    {plan.update ? (freshReply ? <>{edit}{done}</> : <>{done}{edit}</>) :
      reply ? <>{update}{ask}</> : <>{ask}{update}</>}
  </Decision>;
}

export function PlanSheet({ plan }: { plan: Plan }) {
  const reply = plan.lastReply;
  return <>
    <Sheet title="Task brief" sub={plan.done ? "Done" : plan.update ? "In progress" : "Open"}>
      <dl>
        <div><dt>Assigned to</dt><dd>Bee</dd></div>
        <div><dt>Due</dt><dd>Friday 12 March</dd></div>
        <div><dt>Rooms</dt><dd>Lobby or Room 2</dd></div>
      </dl>
      {plan.update && <div className="caption plan-note"><strong>Team update</strong><p>{plan.update}</p></div>}
    </Sheet>
    {reply && !plan.done && <div className="conversation" data-conversation>
      <h2>Private exchange · demo</h2>
      <p><strong>Bee</strong> {reply.message}</p>
      <p><strong>Ari · example reply</strong> {replies[reply.kind].example}</p>
    </div>}
  </>;
}
