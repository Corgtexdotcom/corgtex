import type { Intent } from "./focus-copy";
import type { FocusDetail, Suggestion } from "./focus-task";

export type Message = Exclude<Intent, "edit" | "start" | "wait" | "step">;
type Prepared = { intent: "note" | "question"; original: string };
type Preview = (Suggestion & { kind: "suggestion"; original: string })
  | { kind: "edit"; draft: string; intent: "comment" | Prepared["intent"]; reviewed: boolean };

export type FocusDraft = {
  scope: string;
  intent?: Intent;
  messages?: Partial<Record<Message, string>>;
  resultRevision?: string;
  preview?: Preview;
  basis?: string;
  prepared?: Prepared;
  title?: string;
  notes?: string;
  day?: string;
};

// Called only after the queue confirms the exact assignment version and timestamp.
export function reconcileDraft(saved: FocusDraft, detail: FocusDetail, submittedDiscussion?: string): FocusDraft | undefined {
  if (!detail.draftScope || saved.scope !== detail.draftScope || !detail.canDiscuss) return;
  // A lost acknowledgement can follow a committed reply. Never offer it again.
  if (submittedDiscussion && submittedDiscussion !== detail.discussionRevision) return;
  const { preview, prepared } = saved;
  const changed = saved.basis !== undefined && saved.basis !== detail.discussionRevision;
  const assistOff = preview?.kind === "suggestion" && !detail.canSuggest;
  const noteDenied = !detail.canEdit && (preview?.intent === "note" || prepared?.intent === "note");
  if (!changed && !assistOff && !noteDenied) return saved;

  const messages = { ...saved.messages };
  // Local preparations and model suggestions are mutually exclusive. Keep only
  // the member's edit, separate from other replies and without obsolete sources.
  const intent = preview?.intent ?? prepared?.intent ?? "question";
  const draft = preview?.draft ?? (prepared && messages[prepared.intent]) ?? "";
  const original = preview?.kind === "suggestion" ? preview.original : prepared?.original;
  if (prepared) delete messages[prepared.intent];
  const edited = !noteDenied && draft.trim() && draft.trim() !== original?.trim();
  return {
    ...saved, messages, prepared: undefined,
    intent: prepared?.intent === saved.intent ? undefined : saved.intent,
    basis: edited ? detail.discussionRevision : undefined,
    preview: edited ? { kind: "edit", reviewed: false, draft, intent } : undefined,
  };
}
