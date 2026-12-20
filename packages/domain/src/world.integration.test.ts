import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAction, createActionChecklistItem } from "./actions";
import { readActionFocus } from "./action-focus";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { commandWorld, readWorld, readWorldMap, readWorldTask, readWorldUpdate, worldInboxSignal } from "./world";

beforeEach(() => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("workspace world transport", () => {
  it("requires the current member and never accepts a client-supplied visibility scope", async () => {
    const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
    const command = { kind: "CHAT", recipientId: partner.memberId, body: "Ready?", requestId: randomUUID() };
    await expect(commandWorld(owner.actor, workspaceId, { memberId: partner.memberId, command }))
      .rejects.toMatchObject({ status: 409 });
    await expect(readWorld(owner.actor, workspaceId, { workspaceId, visibleCircleIds: [] }))
      .rejects.toMatchObject({ status: 400 });
    expect((await worldInboxSignal(partner.actor, workspaceId)).event).toBeNull();
    const reply = await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command });
    expect(reply).toMatchObject({ id: (await worldInboxSignal(partner.actor, workspaceId)).event });
    const inbox = await readWorldUpdate(partner.actor, workspaceId, { part: "inbox" });
    expect(inbox.changes.inbox).toEqual((await readWorld(partner.actor, workspaceId)).inbox);
    const map = await readWorldMap(partner.actor, workspaceId);
    expect(map).toMatchObject({ viewer: { id: partner.memberId }, people: [], roles: [], actions: [], agents: [], inbox: { items: [] } });
    expect(JSON.stringify(map)).not.toContain(command.body);
    expect(inbox.changes).not.toHaveProperty("people");
    await expect(readWorldUpdate(partner.actor, workspaceId, { part: "agents", circleIds: ["other"] }))
      .rejects.toMatchObject({ status: 400 });
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(readWorldMap(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(readWorld(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command }))
      .rejects.toMatchObject({ status: 404 });
    await expect(worldInboxSignal(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
  });

  it("loads details on demand, advances the native checklist and transfers ownership into Focus", async () => {
    const [{ workspaceId, owner, partner, admin }] = await seedCommitmentOrganizations(["startup"]);
    const input = { workspaceId, title: "Inspect delivery", bodyMd: "Check the carrier reference.", assigneeMemberId: owner.memberId };
    const action = await createAction(owner.actor, { ...input, isPrivate: false });
    const personal = await createAction(owner.actor, { ...input, title: "Private draft", isPrivate: true });
    const params = { workspaceId, actionId: action.id };
    await createActionChecklistItem(owner.actor, { ...params, title: "Inspect crate" });
    const snapshot = await readWorld(owner.actor, workspaceId);
    const map = await readWorldMap(owner.actor, workspaceId);
    expect(map).toMatchObject({ circles: snapshot.circles, flows: snapshot.flows, batches: snapshot.batches, actions: [] });
    for (const part of ["agents", "operations"]) {
      const update = await readWorldUpdate(owner.actor, workspaceId, { part });
      expect(snapshot).toMatchObject(update.changes);
      expect(update.changes).not.toHaveProperty("actions");
    }
    expect(JSON.stringify(snapshot)).not.toMatch(/Private draft|carrier reference|Inspect crate/);
    await expect(readWorldTask(owner.actor, workspaceId, personal.id)).rejects.toMatchObject({ status: 404 });
    const detail = await readWorldTask(owner.actor, workspaceId, action.id);
    expect(detail).toMatchObject({ total: 1, done: 0, next: { title: "Inspect crate" }, body: input.bodyMd });
    const step = { kind: "STEP", checklistItemId: detail.next!.id, actionId: action.id,
      expectedUpdatedAt: detail.updatedAt, expectedVersion: detail.version };
    await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: step });
    const current = await readWorldTask(owner.actor, workspaceId, action.id);
    expect(current).toMatchObject({ done: 1, next: null });
    const result = await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
      kind: "OFFER", requestId: randomUUID(), recipientId: partner.memberId, body: "Can you sign?",
      actionId: action.id, expectedVersion: current.version, expectedUpdatedAt: current.updatedAt,
    } });
    expect(result).toHaveProperty("id");
    if (!("id" in result)) throw Error("Missing offer");
    expect((await readWorld(admin.actor, workspaceId)).inbox.items).toEqual([]);
    expect((await readWorld(partner.actor, workspaceId)).inbox.items[0]).toMatchObject({ status: "pending" });
    await commandWorld(partner.actor, workspaceId, { memberId: partner.memberId,
      command: { kind: "ACCEPT", offerId: result.id, requestId: randomUUID() } });
    const task = (await readActionFocus(partner.actor, workspaceId)).items[0];
    expect(task.id).toBe(action.id);
    await commandWorld(partner.actor, workspaceId, { memberId: partner.memberId, command: {
      kind: "COMPLETE", actionId: task.id, expectedVersion: task.version, expectedUpdatedAt: task.updatedAt,
    } });
    expect((await readWorld(owner.actor, workspaceId)).actions).toEqual([]);
  });
});
