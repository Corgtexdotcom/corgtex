import { resultSources, sourceChangeMessage, type ResultSources } from "@/components/TaskSources";
import type { Intent } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import type { Preparation } from "./focus-preparation";
import type { FocusDetail, Suggestion } from "./focus-task";

export type Message = Exclude<Intent, "edit" | "start" | "wait" | "step">;
type Reply = "comment" | "question" | "call";
type Prepared = { intent: "note" | "question"; original: string };
type Preview = (Suggestion & { kind: "suggestion"; original: string })
  | { kind: "edit"; draft: string; intent: "comment" | Prepared["intent"]; reviewed: boolean; linkedChange?: boolean };

export function replyBasis(detail: FocusDetail) {
  return { expectedDiscussionRevision: detail.discussionRevision, ...resultSources(detail) };
}
type ReplyBasis = ReturnType<typeof replyBasis>;

export type FocusDraft = {
  scope: string;
  intent?: Intent;
  messages?: Partial<Record<Message, string>>;
  replyRevisions?: Partial<Record<Reply, ReplyBasis>>;
  resultRevision?: string;
  resultSources?: ResultSources;
  taskChanged?: boolean;
  preview?: Preview;
  basis?: ReplyBasis;
  prepared?: Prepared;
  title?: string;
  notes?: string;
  day?: string;
};

// A member may edit several alternatives before choosing one. Reviewing one
// must never mark a different reply as current.
export function replyChange(draft: FocusDraft, intent: Intent | undefined, detail: FocusDetail) {
  if (intent !== "comment" && intent !== "question" && intent !== "call" && intent !== "note") return;
  const prepared = draft.prepared?.intent === intent;
  const basis = prepared ? draft.basis : intent !== "note" && draft.replyRevisions?.[intent];
  if (!basis || (!prepared && !draft.messages?.[intent]?.trim())) return;
  if (sourceChangeMessage(basis, detail)) return "linked" as const;
  if (basis.expectedDiscussionRevision !== detail.discussionRevision) return "discussion" as const;
}

type Assignment = Pick<FocusItem, "id" | "version" | "updatedAt">;
export type FocusDrafts = Record<string, { version: number; updatedAt: string; draft: FocusDraft }>;

// Checklist progress changes the timestamp without changing the assignment
// version. Only the member's own result can cross that boundary, for review.
// Inactive drafts must also pass the member check when their task is opened.
export function retainDrafts(
  previous: FocusDrafts, items: Assignment[], detail?: FocusDetail, submittedDiscussion?: string, preparation?: Preparation,
) {
  const retained: FocusDrafts = {};
  for (const { id, version, updatedAt } of items) {
    const saved = previous[id];
    if (!saved || saved.version !== version) continue;
    let draft = saved.draft;
    if (saved.updatedAt !== updatedAt) {
      const complete = draft.messages?.complete;
      if (!complete?.trim()) continue;
      draft = { scope: draft.scope, intent: "complete", messages: { complete },
        resultRevision: draft.resultRevision, resultSources: draft.resultSources, taskChanged: true };
    }
    if (id === detail?.id) {
      const checked = reconcileDraft(draft, detail, submittedDiscussion, preparation);
      if (!checked) continue;
      draft = checked;
    }
    retained[id] = { version, updatedAt, draft };
  }
  if (detail && preparation) {
    const { id, version, updatedAt } = detail;
    const draft = retained[id]?.draft ?? { scope: detail.draftScope };
    const bound = bindPreparation(draft, detail, preparation);
    if (bound !== draft) retained[id] = { version, updatedAt, draft: bound };
  }
  return retained;
}

// Bind on first display, including when dismissing an older edit reveals a
// new confirmation. An untouched preparation can be sent without a keystroke.
export function bindPreparation(draft: FocusDraft, detail: FocusDetail, preparation: Preparation): FocusDraft {
  const { intent, draft: original } = preparation;
  if (!original || (intent !== "question" && intent !== "note") || draft.preview || draft.prepared
    || draft.messages?.[intent] !== undefined) return draft;
  return { ...draft, basis: replyBasis(detail), prepared: { intent, original } };
}

export function reconcileDraft(
  saved: FocusDraft, detail: FocusDetail, submittedDiscussion?: string, preparation?: Preparation,
): FocusDraft | undefined {
  if (!detail.draftScope || saved.scope !== detail.draftScope || !detail.canDiscuss) return;
  if (saved.taskChanged && !detail.canEdit) return;
  // A lost acknowledgement can follow a committed reply. Never offer it again.
  if (submittedDiscussion && submittedDiscussion !== detail.discussionRevision) return;
  const { preview, prepared } = saved;
  const linkedChange = !!saved.basis && !!sourceChangeMessage(saved.basis, detail);
  const changed = linkedChange || (saved.basis !== undefined && saved.basis.expectedDiscussionRevision !== detail.discussionRevision);
  const assistOff = preview?.kind === "suggestion" && !detail.canSuggest;
  const noteDenied = !detail.canEdit && (preview?.intent === "note" || prepared?.intent === "note");
  if (!changed && !assistOff && !noteDenied) return saved;
  // The same confirmation can still be visible after a proposal is withdrawn.
  // Preserve the original basis so replyChange requires a deliberate review.
  if (linkedChange && prepared && !noteDenied && !preview && preparation?.intent === prepared.intent
    && preparation.draft === prepared.original) return saved;

  const messages = { ...saved.messages };
  // Local preparations and model suggestions are mutually exclusive. Keep only
  // the member's edit, separate from other replies and without obsolete sources.
  const intent = preview?.intent ?? prepared?.intent ?? "question";
  const draft = preview?.draft ?? (prepared && messages[prepared.intent]) ?? "";
  const original = preview?.kind === "suggestion" ? preview.original : prepared?.original;
  const replyRevisions = { ...saved.replyRevisions };
  if (prepared) {
    delete messages[prepared.intent];
    if (prepared.intent === "question") delete replyRevisions.question;
  }
  const edited = !noteDenied && draft.trim() && draft.trim() !== original?.trim();
  return {
    ...saved, messages, replyRevisions, prepared: undefined,
    intent: prepared?.intent === saved.intent ? undefined : saved.intent,
    basis: edited ? replyBasis(detail) : undefined,
    preview: edited ? { kind: "edit", reviewed: false, draft, intent, ...(linkedChange && { linkedChange }) } : undefined,
  };
}
