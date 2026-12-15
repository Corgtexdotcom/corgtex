import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadFocusTask, postFocusReply, updateFocusTask } from "./focus-task";

const send = vi.fn();
const expectedUpdatedAt = "2031-03-14T12:00:00.000Z";
beforeEach(() => vi.stubGlobal("fetch", send));
afterEach(() => { send.mockReset(); vi.unstubAllGlobals(); });

it("isolates each detail request, reply and versioned edit to the selected task", async () => {
  const signal = new AbortController().signal;
  const detail = { id: "t 1", version: 4, updatedAt: expectedUpdatedAt, body: "Bring keys", canEdit: true, canDiscuss: true,
    checklist: { done: 0, total: 0 }, discussion: [] };
  const url = "/api/workspaces/a%20b/focus/t%201";
  send.mockResolvedValueOnce(Response.json(detail));
  expect(await loadFocusTask("a b", "t 1", signal)).toEqual(detail);
  expect(send).toHaveBeenCalledWith(url, expect.objectContaining({ signal, cache: "no-store" }));
  send.mockResolvedValueOnce(Response.json({ ok: true }));
  await postFocusReply("a b", "t 1", "question", " Which keys? ", 4, expectedUpdatedAt);
  expect(send).toHaveBeenLastCalledWith(url, expect.objectContaining({
    method: "POST", body: JSON.stringify({ kind: "question", body: "Which keys?", expectedVersion: 4, expectedUpdatedAt }),
  }));
  send.mockResolvedValueOnce(Response.json({ ok: true }));
  await updateFocusTask("a b", "t 1", 4, { dueAt: null }, expectedUpdatedAt);
  expect(send).toHaveBeenLastCalledWith(url, expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ dueAt: null, expectedVersion: 4, expectedUpdatedAt }),
  }));
});

it("fails closed on stale, denied and unconfirmed writes without resending text", async () => {
  const reply = () => postFocusReply("w", "t", "call", "Can we talk today?", 1, expectedUpdatedAt);
  for (const [status, code] of [[403, "unavailable"], [409, "stale"], [400, "invalid"], [500, "unknown"]] as const) {
    send.mockResolvedValueOnce(new Response(null, { status }));
    await expect(reply()).rejects.toThrow(code);
  }
  send.mockRejectedValueOnce(new Error("Lost connection"));
  await expect(reply()).rejects.toThrow("unknown");
  send.mockResolvedValueOnce(new Response("Login"));
  await expect(reply()).rejects.toThrow("unknown");
  expect(send).toHaveBeenCalledTimes(6);
});
