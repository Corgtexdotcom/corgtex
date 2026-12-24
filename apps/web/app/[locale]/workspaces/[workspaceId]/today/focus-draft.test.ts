import { expect, it } from "vitest";
import { reconcileDraft, type FocusDraft } from "./focus-draft";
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

it("keeps a member's edit separate from an earlier reply and drops obsolete AI context", () => {
  const draft = reconcileDraft(saved, detail)!;
  expect(draft.messages).toEqual(saved.messages);
  expect(draft.preview).toEqual({ kind: "edit", reviewed: false, intent: "comment", draft: preview.draft });
  expect(draft.basis).toBe("new");
  expect(reconcileDraft(draft, detail)).toBe(draft);
  const reviewed: FocusDraft = { ...draft, preview: { kind: "edit", reviewed: true, draft: "Twelve?" } };
  expect(reconcileDraft(reviewed, { ...detail, discussionRevision: "newer" })?.preview?.kind).toBe("edit");
  expect(reconcileDraft(reviewed, { ...detail, discussionRevision: "newer" })?.preview).toMatchObject({ reviewed: false });
});

it("never reoffers a possibly committed reply, crossed membership or revoked draft", () => {
  expect(reconcileDraft(saved, detail, "old")).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, draftScope: "other" })).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, canDiscuss: false })).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, canSuggest: false })?.preview).toBeUndefined();
  expect(reconcileDraft(saved, { ...detail, discussionRevision: "old" }, "old")).toBe(saved);
});

it("retires untouched suggestions and stale prepared notes without losing a manual reply", () => {
  for (const text of ["", " ", preview.original, preview.original + " "]) {
    expect(reconcileDraft({ ...saved, preview: { ...preview, draft: text } }, detail)?.preview).toBeUndefined();
  }
  const prepared: FocusDraft = { ...saved, preview: undefined, intent: "note", prepared: "note",
    messages: { ...saved.messages, note: "Outdated instructions" } };
  expect(reconcileDraft(prepared, detail)).toMatchObject({ messages: saved.messages, intent: undefined });
  expect(reconcileDraft(prepared, detail)?.messages?.note).toBeUndefined();
});
