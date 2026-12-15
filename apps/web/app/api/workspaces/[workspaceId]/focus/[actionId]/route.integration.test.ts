import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { createAction, createActionChecklistItem, getAction, listDeliberationEntries, postDeliberationEntry, updateAction } from "@corgtex/domain";
import { env } from "@corgtex/shared";
import { seedCommitmentOrganizations } from "../../../../../../../../packages/domain/src/testing/commitment-fixtures";
import { GET, PATCH, POST } from "./route";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ resolveRequestActor: auth }));
afterEach(() => { vi.unstubAllEnvs(); auth.mockReset(); });

async function fixture() {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
  const { id: actionId, version, updatedAt } = await createAction(partner.actor, {
    workspaceId, title: "Open the workshop", bodyMd: "Bring keys", isPrivate: false, assigneeMemberId: owner.memberId,
  });
  auth.mockResolvedValue(owner.actor);
  const origin = new URL(env.APP_URL).origin;
  const request = (method: "GET" | "POST" | "PATCH", input?: object, headers = {}) => {
    const req = new NextRequest(origin + "/api/workspaces/" + workspaceId + "/focus/" + actionId, {
      method, headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(input),
    });
    return ({ GET, POST, PATCH })[method](req, { params: Promise.resolve({ workspaceId, actionId }) });
  };
  return { workspaceId, actionId, owner, partner, request, version, expectedUpdatedAt: updatedAt.toISOString() };
}

it("works on one assigned action, with the same discussion, edits and completion note as Actions", async () => {
  const { workspaceId, actionId, owner, partner, request } = await fixture();
  await createActionChecklistItem(owner.actor, { workspaceId, actionId, title: "Call key holder" });
  for (const bodyMd of ["First", "Second", "Third"]) {
    await postDeliberationEntry(partner.actor, { workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION", bodyMd });
  }
  const { version, updatedAt: expectedUpdatedAt } = await (await request("GET")).json();
  const original = { expectedVersion: version, expectedUpdatedAt };
  const reply = { ...original, kind: "question", body: "  Which keys?  " };
  expect((await request("POST", reply)).status).toBe(201);
  const response = await request("GET");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const task = await response.json();
  expect(task).toMatchObject({ id: actionId, version, updatedAt: expectedUpdatedAt, body: "Bring keys", canEdit: true, canDiscuss: true,
    checklist: { total: 1, done: 0, next: "Call key holder" },
    discussion: [{ body: "Second", mine: false }, { body: "Third" }, { body: "Which keys?", mine: true }] });
  expect(JSON.stringify(task)).not.toMatch(/@example|authorUserId|targetMember|assignee|first/i);
  expect((await request("PATCH", { ...original, status: "IN_PROGRESS" })).status).toBe(200);
  // A status-only change advances updatedAt, even though the version is unchanged.
  expect((await request("POST", reply)).status).toBe(409);
  expect((await request("PATCH", { ...original, title: "Stale edit" })).status).toBe(409);
  const started = await (await request("GET")).json();
  const current = { expectedVersion: started.version, expectedUpdatedAt: started.updatedAt };
  const dueAt = "2032-05-02T00:00:00.000Z";
  expect((await request("PATCH", { ...current, dueAt, bodyMd: "Bring blue keys" })).status).toBe(200);
  const updated = await getAction(owner.actor, { workspaceId, actionId });
  expect(updated).toMatchObject({ status: "IN_PROGRESS", dueAt: new Date(dueAt), bodyMd: "Bring blue keys" });
  expect((await request("POST", { ...reply, ...current })).status).toBe(409);
  const done = { expectedVersion: updated.version, expectedUpdatedAt: updated.updatedAt.toISOString(), status: "COMPLETED" };
  expect((await request("PATCH", done)).status).toBe(400);
  expect((await request("PATCH", { ...done, completedVia: "Doors unlocked" })).status).toBe(200);
  expect((await request("GET")).status).toBe(404);
  expect(await getAction(owner.actor, { workspaceId, actionId })).toMatchObject({ status: "COMPLETED", completedVia: "Doors unlocked" });
});

it("prevents changes from a stale card, a different origin or a disabled feature", async () => {
  const { workspaceId, actionId, owner, partner, request, version, expectedUpdatedAt } = await fixture();
  const original = { expectedVersion: version, expectedUpdatedAt };
  const reply = { ...original, kind: "call", body: "Can we talk today?" };
  expect((await request("POST", reply, { origin: "https://another.example.test" })).status).toBe(403);
  expect((await request("PATCH", { ...original, assigneeMemberId: partner.memberId })).status).toBe(400);
  vi.stubEnv("CORGTEX_MEMBER_HOME", "0");
  expect((await request("GET")).status).toBe(404);
  expect((await request("POST", reply)).status).toBe(404);
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  await updateAction(owner.actor, { workspaceId, actionId, assigneeMemberId: partner.memberId, expectedVersion: version });
  expect((await request("GET")).status).toBe(404);
  expect((await request("POST", reply)).status).toBe(404);
  expect((await request("PATCH", { ...original, status: "IN_PROGRESS" })).status).toBe(404);
  expect(await listDeliberationEntries(partner.actor, { workspaceId, parentId: actionId, parentType: "ACTION" })).toEqual([]);
  expect((await getAction(partner.actor, { workspaceId, actionId })).status).toBe("OPEN");
});
