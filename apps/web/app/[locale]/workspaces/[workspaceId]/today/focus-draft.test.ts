import { expect, it } from "vitest";
import { reconcileDraft, replyNeedsReview, type FocusDraft } from "./focus-draft";
import type { FocusDetail } from "./focus-task";

const detail: FocusDetail = {
  id: "task", version: 1, updatedAt: "2031-03-14T12:00:00Z", body: null,
  canEdit: true, canDiscuss: true, canSuggest: true, draftScope: "member",
  checklist: { done: 0, total: 0, nextId: null, next: null },
  discussionRevision: "new", discussion: [],
};
const preview = {
  kind: "suggestion", intent: "comment", draft: "I can bring twelve.", original: "Bring the crates.",
  quote: "crates", reason: "Task instructions",
} as const;
const saved: FocusDraft = { scope: "member", basis: "old", preview, messages: { comment: "My earlier reply" } };

it("keeps the discussion each typed alternative was written against across refreshes", () => {
  const manual: FocusDraft = {
    scope: "member", intent: "comment",
    messages: { comment: "I will open at nine.", question: "Can we open at nine?", call: "Call before nine?" },
    replyRevisions: { comment: "old", question: "new", call: "old" },
  };
  const restored = reconcileDraft(manual, detail)!;
  expect(replyNeedsReview(restored, "comment", "new")).toBe(true);
  expect(replyNeedsReview(restored, "call", "new")).toBe(true);
  expect(replyNeedsReview(restored, "question", "new")).toBe(false);
  expect(replyNeedsReview(restored, "question", "later")).toBe(true);
  expect(replyNeedsReview({ ...restored, messages: { comment: "" } }, "comment", "new")).toBe(false);
  expect(reconcileDraft(manual, detail, "old")).toBeUndefined();
});

it("keeps a member's edit separate from an earlier reply and drops obsolete AI context", () => {
  const draft = reconcileDraft(saved, detail)!;
  expect(draft.messages).toEqual(saved.messages);
  expect(draft.preview).toEqual({ kind: "edit", reviewed: false, intent: "comment", draft: preview.draft });
  expect(draft.basis).toBe("new");
  expect(reconcileDraft(draft, detail)).toBe(draft);
  const reviewed: FocusDraft = { ...draft, preview: { kind: "edit", reviewed: true, intent: "question", draft: "Twelve?" } };
  expect(reconcileDraft(reviewed, { ...detail, discussionRevision: "newer" })?.preview?.kind).toBe("edit");
  expect(reconcileDraft(reviewed, { ...detail, discussionRevision: "newer" })?.preview).toMatchObject({ reviewed: false });
});

it("never reoffers a possibly committed reply, crossed membership or revoked draft", () => {
  expect(reconcileDraft(saved, detail, "old")).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, draftScope: "other" })).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, canDiscuss: false })).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, discussionRevision: "old" }, "old")).toBe(saved);
});

it("preserves edits without model context when assistance goes offline", () => {
  const offline = { ...detail, canSuggest: false, discussionRevision: "old" };
  const draft = reconcileDraft(saved, offline)!;
  expect(draft.preview).toEqual({ kind: "edit", reviewed: false, intent: "comment", draft: preview.draft });
  expect(reconcileDraft(draft, offline)).toBe(draft);
  expect(reconcileDraft({ ...saved, preview: { ...preview, draft: preview.original } }, offline)?.preview).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, canSuggest: false })).toEqual(reconcileDraft(saved, detail));
});

it("retires untouched suggestions and stale prepared notes without losing a manual reply", () => {
  for (const text of ["", " ", preview.original, preview.original + " "]) {
    expect(reconcileDraft({ ...saved, preview: { ...preview, draft: text } }, detail)?.preview).toBeUndefined();
  }
  const prepared: FocusDraft = { ...saved, preview: undefined, intent: "note", prepared: { intent: "note", original: "Outdated instructions" },
    messages: { ...saved.messages, note: "Outdated instructions" } };
  expect(reconcileDraft(prepared, detail)).toMatchObject({ messages: saved.messages, intent: undefined });
  expect(reconcileDraft(prepared, detail)?.messages?.note).toBeUndefined();
});

it.each(["question", "note"] as const)("requires review of an edited prepared %s on each discussion change", intent => {
  const prepared: FocusDraft = { ...saved, preview: undefined, intent, prepared: { intent, original: "Use the west gate." },
    messages: { ...saved.messages, [intent]: "Use the west gate after ten." } };
  const draft = reconcileDraft(prepared, { ...detail, canSuggest: false })!;
  expect(draft.messages).toEqual(saved.messages);
  expect(draft.preview).toEqual({ kind: "edit", reviewed: false, intent, draft: "Use the west gate after ten." });
  expect(prepared.messages?.[intent]).toBe("Use the west gate after ten.");
  const reviewed: FocusDraft = { ...draft, preview: { kind: "edit", reviewed: true, intent, draft: "After ten." } };
  expect(reconcileDraft(reviewed, { ...detail, canSuggest: false })).toBe(reviewed);
  expect(reconcileDraft(reviewed, { ...detail, discussionRevision: "later" })?.preview).toMatchObject({ reviewed: false });
  const readOnly = { ...detail, canEdit: false };
  expect(!!reconcileDraft(prepared, readOnly)?.preview).toBe(intent === "question");
  expect(!!reconcileDraft(reviewed, readOnly)?.preview).toBe(intent === "question");
});
