import { expect, it } from "vitest";
import { bindPreparation, reconcileDraft, replyBasis, replyChange, retainDrafts, type FocusDraft, type FocusDrafts } from "./focus-draft";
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
const old = replyBasis({ ...detail, discussionRevision: "old" });
const saved: FocusDraft = { scope: "member", basis: old, preview, messages: { comment: "My earlier reply" } };

it("keeps the discussion each typed alternative was written against across refreshes", () => {
  const manual: FocusDraft = {
    scope: "member", intent: "comment",
    messages: { comment: "I will open at nine.", question: "Can we open at nine?", call: "Call before nine?" },
    replyRevisions: { comment: old, question: replyBasis(detail), call: old },
  };
  const restored = reconcileDraft(manual, detail)!;
  expect(replyChange(restored, "comment", detail)).toBe("discussion");
  expect(replyChange(restored, "call", detail)).toBe("discussion");
  expect(replyChange(restored, "question", detail)).toBeUndefined();
  expect(replyChange(restored, "question", { ...detail, discussionRevision: "later" })).toBe("discussion");
  expect(replyChange({ ...restored, messages: { comment: "" } }, "comment", detail)).toBeUndefined();
  expect(reconcileDraft(manual, detail, "old")).toBeUndefined();
});

it("reviews each alternative separately when only the client brief changes", () => {
  const before = { ...detail, batchRevision: "original" };
  const after = { ...detail, batchRevision: "corrected" };
  const manual: FocusDraft = {
    scope: "member", messages: { question: "Which proof?", call: "Call Friday?", comment: "I can send it." },
    replyRevisions: { question: replyBasis(after), call: replyBasis(before), comment: replyBasis(before) },
  };
  expect(replyChange(manual, "question", after)).toBeUndefined();
  expect(replyChange(manual, "call", after)).toBe("linked");
  expect(replyChange(manual, "comment", after)).toBe("linked");
  const suggestion = { ...saved, basis: replyBasis(before) };
  expect(reconcileDraft(suggestion, after)?.preview).toEqual({
    kind: "edit", draft: preview.draft, intent: "comment", reviewed: false, linkedChange: true,
  });
  const untouched = { ...suggestion, preview: { ...preview, draft: preview.original } };
  expect(reconcileDraft(untouched, after)?.preview).toBeUndefined();
});

it.each(["note", "question"] as const)("binds a prepared %s before typing and keeps it locked across repeat reads", intent => {
  const preparation = { intent, draft: intent === "note" ? "Use the south gate." : "Can we confirm access?" };
  const before = { ...detail, practiceRevision: "open" };
  const initial = retainDrafts({}, [before], before, undefined, preparation);
  expect(initial.task.draft.basis).toEqual(replyBasis(before));
  expect(replyChange(initial.task.draft, intent, before)).toBeUndefined();
  const changed = retainDrafts(initial, [detail], detail, undefined, preparation);
  const { draft } = retainDrafts(changed, [detail], detail, undefined, preparation).task;
  expect(draft.prepared?.original).toBe(preparation.draft);
  expect(replyChange(draft, intent, detail)).toBe("linked");
  expect(replyChange(draft, "comment", detail)).toBeUndefined();
  expect(replyChange({ ...draft, basis: replyBasis(detail) }, intent, detail)).toBeUndefined();
  const withdrawn = retainDrafts(initial, [detail], detail, undefined, { intent: "comment" });
  expect(withdrawn.task.draft.prepared).toBeUndefined();
  expect(withdrawn.task.draft.preview).toBeUndefined();
});

it("binds the new confirmation when dismissing a superseded edit without changing other replies", () => {
  const preparation = { intent: "note", draft: "Use the main entrance." } as const;
  const current = { ...detail, practiceRevision: "confirmed" };
  const pending = reconcileDraft({ ...saved, preview: undefined, intent: "note",
    prepared: { intent: "note", original: "Use the left entrance." },
    messages: { ...saved.messages, note: "Use the left entrance after two." },
  }, current)!;
  expect(bindPreparation(pending, current, preparation)).toBe(pending);
  const next = bindPreparation({ ...pending, preview: undefined, basis: undefined }, current, preparation);
  expect(next.prepared?.original).toBe(preparation.draft);
  expect(next.messages).toEqual(saved.messages);
  const edited = { ...next, messages: { ...next.messages, note: "Use the main entrance at three." } };
  const restored = reconcileDraft(edited, detail, undefined, preparation)!;
  expect(restored.messages).toEqual(edited.messages);
  expect(replyChange(restored, "note", detail)).toBe("linked");
});

it("keeps a member's edit separate from an earlier reply and drops obsolete AI context", () => {
  const draft = reconcileDraft(saved, detail)!;
  expect(draft.messages).toEqual(saved.messages);
  expect(draft.preview).toEqual({ kind: "edit", reviewed: false, intent: "comment", draft: preview.draft });
  expect(draft.basis).toEqual(replyBasis(detail));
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

const pickup: FocusDrafts = {
  task: { version: 1, updatedAt: "before", draft: {
    ...saved, intent: "step", messages: { complete: "42 collected", question: "Use the old gate?" },
    title: "Old gate", resultRevision: "old", resultSources: { expectedProposalRevision: "gate-policy" },
  } },
};

it("keeps only the unsent result for review when a step changes on another card", () => {
  const other = { ...detail, id: "other" };
  const parked = retainDrafts(pickup, [other, detail], other);
  expect(parked.other).toBeUndefined();
  const next = retainDrafts(parked, [detail], detail);
  expect(next.task.draft).toEqual({
    scope: "member", intent: "complete", messages: { complete: "42 collected" },
    taskChanged: true, resultRevision: "old", resultSources: { expectedProposalRevision: "gate-policy" },
  });
  expect(retainDrafts(next, [detail], detail)).toEqual(next);
  expect(retainDrafts(next, [detail], { ...detail, draftScope: "new seat" })).toEqual({});
});

it("drops a result after removal, reassignment, permission loss or an unconfirmed reply", () => {
  expect(retainDrafts(pickup, [])).toEqual({});
  expect(retainDrafts(pickup, [{ ...detail, version: 3 }])).toEqual({});
  expect(retainDrafts(pickup, [detail], { ...detail, canEdit: false })).toEqual({});
  expect(retainDrafts(pickup, [detail], detail, "old")).toEqual({});
});

it("keeps alternatives on the exact timestamp but never revives them after a step", () => {
  const unchanged = { ...detail, updatedAt: "before", discussionRevision: "old" };
  expect(retainDrafts(pickup, [unchanged], unchanged)).toEqual(pickup);
  const withoutResult = { task: { ...pickup.task, draft: saved } };
  expect(retainDrafts(withoutResult, [detail], detail)).toEqual({});
});
