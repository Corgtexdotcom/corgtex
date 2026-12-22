"use client";

import { createContext, useActionState, useContext, useState, type ReactNode } from "react";
import { submitAgentFeedbackAction } from "./actions";

const ReplyContext = createContext<{
  submit: (form: FormData) => void;
  pending: boolean;
} | null>(null);

// Losing reviewer access invalidates every open card, including other drafts.
export function AgentReplies({ children, denied, changed, sent }: {
  children: ReactNode;
  denied: ReactNode;
  changed: string;
  sent: string;
}) {
  const [outcome, submit, pending] = useActionState(submitAgentFeedbackAction, null);
  if (outcome === "denied") return <div role="alert" className="nr-item">{denied}</div>;
  return (
    <ReplyContext.Provider value={{ submit, pending }}>
      <div className="stack" style={{ gap: 24 }}>
        {outcome === "changed" && <p role="alert">{changed}</p>}
        {outcome === "sent" && <p role="status">{sent}</p>}
        {children}
      </div>
    </ReplyContext.Provider>
  );
}

export function AgentReplyForm({ workspaceId, runId, stepId, label, placeholder, button }: {
  workspaceId: string;
  runId: string;
  stepId: string;
  label: string;
  placeholder: string;
  button: string;
}) {
  const reply = useContext(ReplyContext);
  const [text, setText] = useState("");
  if (!reply) return null;
  return (
    <form action={reply.submit} style={{ marginTop: 16 }} aria-busy={reply.pending}>
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="agentRunId" value={runId} />
      <input type="hidden" name="stepId" value={stepId} />
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <label htmlFor={`agent-feedback-${runId}`} className="sr-only">{label}</label>
        <textarea
          id={`agent-feedback-${runId}`}
          name="feedback"
          placeholder={placeholder}
          style={{ flex: 1, minWidth: 0, minHeight: 60, padding: 8, borderRadius: 6, border: "1px solid var(--line)", background: "transparent", color: "var(--text)" }}
          required
          maxLength={4000}
          value={text}
          onChange={event => setText(event.target.value)}
          readOnly={reply.pending}
        />
        <button type="submit" className="primary small" disabled={reply.pending || !text.trim()}>{button}</button>
      </div>
    </form>
  );
}
