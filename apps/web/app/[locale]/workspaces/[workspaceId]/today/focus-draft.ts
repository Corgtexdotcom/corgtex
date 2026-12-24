import type { Intent } from "./focus-copy";
import type { FocusDetail, Suggestion } from "./focus-task";

export type Message = Exclude<Intent, "edit" | "start" | "wait" | "step">;
type Preview = (Suggestion & { kind: "suggestion"; original: string })
  | (Pick<Suggestion, "draft" | "intent"> & { kind: "edit"; reviewed: boolean });

export type FocusDraft = {
  scope: string;
  intent?: Intent;
  messages?: Partial<Record<Message, string>>;
  preview?: Preview;
  basis?: string;
  prepared?: Message;
  title?: string;
  notes?: string;
  day?: string;
};

// Called only after the queue confirms the exact assignment version and timestamp.
export function reconcileDraft(saved: FocusDraft, detail: FocusDetail, submittedDiscussion?: string): FocusDraft | undefined {
  if (!detail.draftScope || saved.scope !== detail.draftScope || !detail.canDiscuss) return;
  // A lost acknowledgement can follow a committed reply. Never offer it again.
  if (submittedDiscussion && submittedDiscussion !== detail.discussionRevision) return;
  const preview = detail.canSuggest ? saved.preview : undefined;
  if (!saved.basis || saved.basis === detail.discussionRevision) {
    return preview === saved.preview ? saved : { ...saved, preview };
  }

  const messages = { ...saved.messages };
  if (saved.prepared) delete messages[saved.prepared];
  // Keep a person's edit separate from their other replies. The old suggestion,
  // rationale and source excerpt are no longer current.
  const edited = preview && preview.draft.trim() &&
    (preview.kind === "edit" || preview.draft.trim() !== preview.original.trim());
  return {
    ...saved, messages, prepared: undefined,
    intent: saved.prepared === saved.intent ? undefined : saved.intent,
    basis: edited ? detail.discussionRevision : undefined,
    preview: edited ? { kind: "edit", reviewed: false, draft: preview.draft, intent: preview.intent } : undefined,
  };
}
