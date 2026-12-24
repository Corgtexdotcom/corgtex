import { expect, it } from "vitest";
import { focusCopy } from "./focus-copy";
import type { FocusItem } from "./focus-order";
import { prepareFocus } from "./focus-preparation";
import type { FocusDetail } from "./focus-task";

const item: FocusItem = {
  id: "one", title: "Plan the workshop", status: "OPEN", placement: "NORMAL",
  due: null, remindAt: null, updatedAt: "2031-03-14T12:00:00.000Z", version: 1,
};
const task: FocusDetail = {
  ...item, canEdit: true, canDiscuss: true, canSuggest: false, discussion: [],
  draftScope: "scope", discussionRevision: "rev", body: "Waiting for the venue keys.",
  checklist: { done: 0, total: 0, nextId: null, next: null },
};
const en = focusCopy("en");
const es = focusCopy("es");
const reply = (body: string, mine = false, resolved = false) =>
  ({ ...task, discussion: [{ id: "r", author: null, kind: "REACTION", body, mine, resolved, sinceEdit: true }] });

it("uses the missing input verbatim and switches to an update when an answer arrives", () => {
  expect(prepareFocus(item, task, en, true)).toMatchObject({
    intent: "question", draft: "Could we get an update on the venue keys?",
  });
  expect(prepareFocus(item, reply("Pending: floor space"), en, true)).toMatchObject({
    intent: "question", draft: "Can we confirm floor space?",
  });
  expect(prepareFocus(item, reply("Confirmed: Use the lobby for both benches."), en, true)).toMatchObject({
    intent: "note", draft: "Use the lobby for both benches.",
  });
});

it("never prepares an older instruction again after the task changes", () => {
  const saved = reply("Confirmed: Use the lobby.");
  saved.discussion[0].sinceEdit = false;
  expect(prepareFocus(item, saved, en, true)).toEqual({ intent: "comment" });
  saved.discussion[0].sinceEdit = true;
  expect(prepareFocus(item, { ...saved, body: "Use the lobby." }, en, true)).toEqual({ intent: "comment" });
});

it("keeps Spanish wording without translating names", () => {
  expect(prepareFocus(item, { ...task, body: "Pendiente de recibir la llave del taller" }, es, true).draft)
    .toBe("¿Hay novedades sobre la llave del taller?");
  expect(prepareFocus(item, reply("Confirmado: Usar la sala Norte."), es, true).draft)
    .toBe("Usar la sala Norte.");
});

it.each(["Confirmed: Use the lobby if it fits.", "Confirmed: Use the hall. Wait for approval.",
  "Pending: @here", "Confirmed: Use https://example.com", "Confirmed: Use A or B.", "I think the lobby might work."])(
  "does not turn qualified or unsafe discussion into a shared draft (%s)", body => {
    expect(prepareFocus(item, reply(body), en, true)).toEqual({ intent: "comment" });
  });

it("offers a private reminder only for an open question from the member and an eligible queue", () => {
  const own = reply("Are the keys ready?", true);
  expect(prepareFocus(item, own, en, true)).toEqual({ intent: "wait" });
  expect(prepareFocus(item, own, en, false)).toEqual({ intent: "comment" });
  expect(prepareFocus(item, reply("Any news?"), en, true)).toEqual({ intent: "comment" });
  expect(prepareFocus(item, reply("Ready?", true, true), en, true)).toEqual({ intent: "comment" });
});

it("selects only the next open step and never suggests completing the parent", () => {
  const checklist = { done: 1, total: 2, nextId: "s", next: "Check the venue" };
  expect(prepareFocus(item, { ...task, body: null, checklist }, en, true)).toEqual({ intent: "step" });
  expect(prepareFocus(item, { ...task, body: null, checklist: { ...task.checklist, done: 2, total: 2 } }, en, true).intent)
    .toBe("start");
  expect(prepareFocus(item, { ...task, body: null, canEdit: false, checklist }, en, true).intent).toBe("comment");
});
