import { randomUUID } from "node:crypto";
import { prisma } from "@corgtex/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  actionRequestSource,
  createAction, createActionChecklistItem, deleteActionChecklistItem, getAction, returnActionToDraft, updateAction, updateActionChecklistItem,
} from "./actions";
import { runWithPracticeClock, submitPractice } from "./practices";
import { createProposal, reopenProposal, resolveProposal } from "./proposals";
import { reassignRole } from "./roles";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { readWorld, readWorldTask, readWorldUpdate, worldInboxSignal } from "./world";
import { commandWorldInbox, hasIncomingWorldHandoff, readAssignmentNote, readMemberHandoffs, readWorldInbox } from "./world-inbox";

beforeEach(() => { vi.stubEnv("CORGTEX_WORLD", "1"); });
afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const { owner, partner, workspaceId } = team;
  const action = await createAction(owner.actor, {
    workspaceId, assigneeMemberId: owner.memberId, isPrivate: false, title: "Confirm the kiln shipment",
    bodyMd: "Details stay in the action", dueAt: new Date("2027-01-01T00:00:00Z"),
  });
  const offer = {
    kind: "OFFER", requestId: randomUUID(), recipientId: partner.memberId, body: "Can you check this before dispatch?",
    actionId: action.id, expectedVersion: action.version, expectedUpdatedAt: action.updatedAt.toISOString(),
  };
  const current = () => prisma.action.findUniqueOrThrow({ where: { id: action.id } });
  return { ...team, offer, action, current };
}

function reply(kind: "ACCEPT" | "DECLINE" | "WITHDRAW", offerId: string) {
  return { kind, offerId, requestId: randomUUID() };
}

describe("direct conversations and consensual action handoffs", () => {
  it("rechecks the selected responsibility without forwarding private history or moving existing offers", async () => {
    const { workspaceId, admin, owner, partner, observer, offer, current } = await fixture();
    const role = (await readWorld(owner.actor, workspaceId)).roles.find(r => r.memberIds.includes(partner.memberId))!;
    const viaRole = { circleId: role.circleId, roleId: role.id };
    const send = (command: unknown) => commandWorldInbox(owner.actor, workspaceId, command);
    const chat = { kind: "CHAT", requestId: randomUUID(), recipientId: partner.memberId, body: "Check the bay?" };
    const first = await send({ ...chat, viaRole });
    const pending = await send({ ...offer, viaRole });
    const expiresAt = new Date(Date.now() + 60_000);
    await reassignRole(admin.actor, { workspaceId, roleId: role.id,
      fromMemberId: partner.memberId, toMemberId: observer.memberId, expiresAt });

    const stale = { code: "ROLE_CHANGED", status: 409 };
    const freshChat = { ...chat, requestId: randomUUID() };
    await expect(send({ ...freshChat, viaRole })).rejects.toMatchObject(stale);
    // Retry an already committed delivery after the rotation, never create a second one.
    expect(await send({ ...chat, viaRole })).toEqual(first);
    expect(await send({ ...offer, viaRole })).toEqual(pending);
    expect((await readWorldInbox(observer.actor, workspaceId)).items).toEqual([]);
    await send(freshChat);
    await commandWorldInbox(partner.actor, workspaceId, reply("DECLINE", pending.id));
    const retry = { ...offer, requestId: randomUUID(), viaRole };
    await expect(send(retry)).rejects.toMatchObject(stale);
    const revised = { ...retry, recipientId: observer.memberId };
    await expect(send({ ...revised, viaRole: { ...viaRole, circleId: randomUUID() } })).rejects.toMatchObject(stale);
    await send(revised);
    expect((await readWorldInbox(observer.actor, workspaceId)).items).toMatchObject([
      { kind: "OFFER", actionId: offer.actionId, status: "pending" },
    ]);
    expect((await current()).assigneeMemberId).toBe(owner.memberId);
    vi.useFakeTimers({ toFake: ["Date"], now: expiresAt });
    try {
      await expect(send({ ...chat, viaRole, recipientId: observer.memberId, requestId: randomUUID() }))
        .rejects.toMatchObject(stale);
    } finally { vi.useRealTimers(); }
  });

  it("keeps direct chat personal, stable under retries and isolated across workspaces", async () => {
    const [team, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
    const { workspaceId, owner, partner, admin, observer } = team;
    const chat = { kind: "CHAT", requestId: randomUUID(), recipientId: partner.memberId, body: "  Need some help?  " };
    const send = () => commandWorldInbox(owner.actor, workspaceId, chat);
    const [one, two] = await Promise.all([send(), send()]);
    expect(one).toEqual(two);
    await expect(commandWorldInbox(owner.actor, workspaceId, { ...chat, body: "Different text" }))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    for (const viewer of [owner, partner]) {
      const { items } = await readWorldInbox(viewer.actor, workspaceId);
      expect(items).toEqual([{
        id: one.id, senderId: owner.memberId, recipientId: partner.memberId, kind: "CHAT", body: "Need some help?",
        actionId: null, actionTitle: null, actionDue: null, actionStatus: null, actionUpdatedAt: null,
        status: null, offerId: null, createdAt: expect.any(String),
      }]);
    }
    for (const viewer of [admin, observer]) {
      expect((await readWorldInbox(viewer.actor, workspaceId, { peerId: owner.memberId })).items).toEqual([]);
    }
    await prisma.member.create({ data: { userId: owner.actor.user.id, workspaceId: other.workspaceId } });
    expect((await readWorldInbox(owner.actor, other.workspaceId)).items).toEqual([]);
    await expect(commandWorldInbox(owner.actor, other.workspaceId, chat)).rejects.toMatchObject({ status: 404 });
    await expect(commandWorldInbox(owner.actor, workspaceId, {
      ...chat, requestId: randomUUID(), recipientId: owner.memberId,
    })).rejects.toMatchObject({ status: 400 });
  });

  it("requires a fresh review after expiry or a new ruling, but can replay a committed handoff", async () => {
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    vi.stubEnv("CORGTEX_PRACTICES", "1");
    const [{ workspaceId, admin, owner, observer, partner }] = await seedCommitmentOrganizations(["startup"]);
    const caseId = randomUUID(), endsAt = "2027-04-15T09:00:00.000Z";
    const submit = (person: typeof owner, expectedVersion: number, step: Parameters<typeof submitPractice>[2]["step"]) =>
      submitPractice(person.actor, workspaceId, { caseId, requestId: randomUUID(), expectedVersion, step });
    await prisma.approvalPolicy.create({ data: { workspaceId, subjectType: "PROPOSAL", mode: "CONSENT", decisionWindowHours: 48 } });
    const proposal = await createProposal(admin.actor, { workspaceId, title: "Gate access", bodyMd: "Check in", isPrivate: false });
    const link = { workspaceId, proposalId: proposal.id };
    const adopt = (decisionMd: string) => resolveProposal(admin.actor, { ...link, outcome: "ADOPTED", decisionMd });
    await adopt("Use the intercom");
    const { action, sent, initial } = await runWithPracticeClock("2027-04-15T08:00:00.000Z", async () => {
      await submit(admin, 0, { kind: "OPEN", method: "CONSENT", title: "Pickup", source: "Roster", terms: "Gate B",
        fallback: "Gate A", leadId: owner.memberId, eligibleIds: [observer.memberId], endsAt });
      await submit(observer, 1, { kind: "RESPOND", choice: "YES", evidence: "Available" });
      await submit(owner, 2, { kind: "DECIDE", evidence: "Agreed" });
      const action = await createAction(owner.actor, {
        ...link, title: "Coordinate pickup", assigneeMemberId: owner.memberId, isPrivate: false,
        source: { ...actionRequestSource("WEB_REQUEST", owner.actor.user.id, "own-work:" + randomUUID()), groupId: "practice:" + caseId },
      });
      const sent = await commandWorldInbox(owner.actor, workspaceId, {
        kind: "OFFER", requestId: randomUUID(), recipientId: partner.memberId, body: "Confirm access",
        actionId: action.id, expectedVersion: action.version, expectedUpdatedAt: action.updatedAt.toISOString(),
      });
      return { action, sent, initial: await readWorldTask(partner.actor, workspaceId, action.id) };
    });
    const replyCommand = reply("ACCEPT", sent.id);
    const accept = (review?: typeof initial) => commandWorldInbox(partner.actor, workspaceId, {
      ...replyCommand, expectedPracticeRevision: review?.practiceRevision, expectedProposalRevision: review?.proposal?.revision,
    });
    await runWithPracticeClock(endsAt, async () => {
      const conflict = { status: 409, code: "SOURCE_CHANGED" };
      await expect(accept()).rejects.toMatchObject(conflict);
      await expect(accept(initial)).rejects.toMatchObject(conflict);
      const expired = await readWorldTask(partner.actor, workspaceId, action.id);
      expect(expired.practices).toMatchObject([{ phase: "EXPIRED" }]);
      await reopenProposal(admin.actor, link);
      await adopt("Call the desk instead");
      await expect(accept(expired)).rejects.toMatchObject(conflict);
      expect(await prisma.action.findUniqueOrThrow({ where: { id: action.id } })).toEqual(action);
      const fresh = await readWorldTask(partner.actor, workspaceId, action.id);
      const receipt = await accept(fresh);
      await reopenProposal(admin.actor, link);
      expect(await accept(fresh)).toEqual(receipt);
      expect(await prisma.action.findUniqueOrThrow({ where: { id: action.id } }))
        .toMatchObject({ assigneeMemberId: partner.memberId, version: action.version + 1 });
    });
  });

  it("transfers the original action exactly once when the named recipient accepts", async () => {
    const { workspaceId, owner, partner, admin, observer, action, offer, current } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    expect(await current()).toEqual(action);
    await expect(commandWorldInbox(owner.actor, workspaceId, { ...offer, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: "OFFER_PENDING" });
    const { items } = await readWorldInbox(partner.actor, workspaceId);
    expect(items).toMatchObject([{ id: sent.id, status: "pending", actionTitle: action.title,
      actionDue: action.dueAt?.toISOString(), body: offer.body }]);
    expect(JSON.stringify(items)).not.toContain(action.bodyMd);
    for (const invalid of [owner, admin, observer]) {
      await expect(commandWorldInbox(invalid.actor, workspaceId, reply("ACCEPT", sent.id))).rejects.toMatchObject({ status: 404 });
    }
    const accept = reply("ACCEPT", sent.id);
    const [a, b] = await Promise.all([1, 2].map(() => commandWorldInbox(partner.actor, workspaceId, accept)));
    expect(a).toEqual(b);
    expect(await current()).toMatchObject({ id: action.id, assigneeMemberId: partner.memberId, version: action.version + 1 });
    expect(await prisma.action.count({ where: { workspaceId } })).toBe(1);
    expect(await prisma.workItemVersion.count({ where: { entityId: action.id } })).toBe(1);
    expect(await prisma.event.count({ where: { workspaceId, aggregateId: action.id, type: "action.assigned" } })).toBe(1);
    for (const viewer of [owner, partner]) {
      expect((await readWorldInbox(viewer.actor, workspaceId)).items).toMatchObject([
        { id: sent.id, status: "accepted" }, { id: a.id, kind: "ACCEPT", offerId: sent.id, senderId: partner.memberId },
      ]);
    }
    await expect(commandWorldInbox(owner.actor, workspaceId, reply("WITHDRAW", sent.id)))
      .rejects.toMatchObject({ code: "OFFER_CLOSED" });
  });

  it("keeps acceptance history separate from the current outcome and redacts withdrawn work", async () => {
    const { workspaceId, owner, partner, admin, action, offer } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    const accepted = await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id));
    const target = { workspaceId, actionId: action.id };
    const conversation = async () => (await readWorldInbox(owner.actor, workspaceId, { peerId: partner.memberId })).items;
    const completedVia = "Inspection passed, evidence in the dispatch log.";
    const done = await updateAction(partner.actor, { ...target, status: "COMPLETED", completedVia });
    const completed = await conversation();
    const handoffs = () => readMemberHandoffs(owner.actor, workspaceId, owner.memberId);
    expect((await handoffs())?.decisions).toMatchObject([{ kind: "ACCEPT", status: "COMPLETED", assignedToMe: false }]);
    const result = { actionId: action.id, actionStatus: "COMPLETED", actionDue: "2027-01-01T00:00:00.000Z",
      actionUpdatedAt: done.updatedAt.toISOString() };
    expect(completed).toMatchObject([
      { ...result, id: sent.id, kind: "OFFER", status: "accepted", body: offer.body },
      { ...result, id: accepted.id, kind: "ACCEPT", offerId: sent.id, body: "",
        acceptedNote: { body: offer.body, createdAt: completed[0].createdAt } },
    ]);
    expect(JSON.stringify(completed)).not.toContain(completedVia);
    expect(JSON.stringify(completed)).not.toContain(action.bodyMd);

    const reopened = await updateAction(partner.actor, { ...target, status: "OPEN", expectedVersion: done.version });
    expect(reopened.version).toBe(done.version);
    const open = { actionStatus: "OPEN", actionUpdatedAt: reopened.updatedAt.toISOString() };
    expect(await conversation()).toMatchObject([{ ...open, status: "accepted" }, { ...open, kind: "ACCEPT" }]);
    expect((await handoffs())?.decisions).toMatchObject([{ actionId: action.id, kind: "ACCEPT", status: "OPEN" }]);

    await returnActionToDraft(admin.actor, target);
    const hidden = { actionId: null, actionTitle: null, actionDue: null, actionStatus: null, actionUpdatedAt: null, body: "" };
    expect(await conversation()).toMatchObject([{ ...hidden, status: "accepted" }, { ...hidden, kind: "ACCEPT" }]);
    expect((await conversation())[1]).not.toHaveProperty("acceptedNote");
    expect(await handoffs()).toBeNull();
  });

  it("keeps decisions between the participants and separates them from current ownership", async () => {
    const { workspaceId, owner, partner, observer, action, offer } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    await commandWorldInbox(partner.actor, workspaceId, reply("DECLINE", sent.id));
    const read = () => readMemberHandoffs(owner.actor, workspaceId, owner.memberId);
    const result = await read();
    expect(result).toMatchObject({ incoming: false, decisions: [{
      actionId: action.id, kind: "DECLINE", answeredByMe: false, assignedToMe: true,
      title: action.title, status: "OPEN", due: action.dueAt!.toISOString(),
    }] });
    for (const value of [offer.body, sent.id, offer.requestId, partner.memberId, owner.memberId]) {
      expect(JSON.stringify(result)).not.toContain(value);
    }
    expect(await readMemberHandoffs(observer.actor, workspaceId, observer.memberId)).toBeNull();
    expect(await readMemberHandoffs(owner.actor, workspaceId, partner.memberId)).toBeNull();
    const renewed = await commandWorldInbox(owner.actor, workspaceId, { ...offer, requestId: randomUUID() });
    await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", renewed.id));
    expect((await read())?.decisions).toMatchObject([
      { kind: "ACCEPT", assignedToMe: false }, { kind: "DECLINE", assignedToMe: false },
    ]);
    expect((await readMemberHandoffs(partner.actor, workspaceId, partner.memberId))?.decisions)
      .toMatchObject([{ kind: "ACCEPT", assignedToMe: true, answeredByMe: true }, { kind: "DECLINE", assignedToMe: true }]);
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: true } });
    expect(await read()).toBeNull();
    expect(await readMemberHandoffs(partner.actor, workspaceId, partner.memberId)).toBeNull();
  });

  it("lets recipients decline and senders withdraw without changing shared work", async () => {
    const { workspaceId, owner, partner, action, offer, current } = await fixture();
    for (const kind of ["DECLINE", "WITHDRAW"] as const) {
      const sent = await commandWorldInbox(owner.actor, workspaceId, { ...offer, requestId: randomUUID() });
      const [valid, invalid] = kind === "DECLINE" ? [partner, owner] : [owner, partner];
      await expect(commandWorldInbox(invalid.actor, workspaceId, reply(kind, sent.id))).rejects.toMatchObject({ status: 404 });
      await commandWorldInbox(valid.actor, workspaceId, reply(kind, sent.id));
      await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
        .rejects.toMatchObject({ code: "OFFER_CLOSED" });
      const { items } = await readWorldInbox(partner.actor, workspaceId);
      expect(items.find(row => row.id === sent.id)?.status).toBe(kind === "DECLINE" ? "declined" : "withdrawn");
    }
    expect(await current()).toEqual(action);
  });

  it("serializes competing acceptances against the same action", async () => {
    const { workspaceId, owner, partner, observer, action, offer, current } = await fixture();
    const peers = [partner, observer];
    const offers = await Promise.all(peers.map(peer => commandWorldInbox(owner.actor, workspaceId,
      { ...offer, recipientId: peer.memberId, requestId: randomUUID() })));
    const results = await Promise.allSettled(peers.map((peer, i) =>
      commandWorldInbox(peer.actor, workspaceId, reply("ACCEPT", offers[i].id))));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "VERSION_CONFLICT" } });
    const winner = peers[results.findIndex(result => result.status === "fulfilled")];
    expect(await current()).toMatchObject({ assigneeMemberId: winner.memberId, version: action.version + 1 });
    expect((await readWorldInbox(owner.actor, workspaceId)).items.filter(row => row.status === "stale")).toHaveLength(1);
  });

  it("retires an offer when the day changes and only reports the current shared deadline", async () => {
    const { workspaceId, owner, partner, action, offer, current } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    const dueAt = new Date("2027-01-04T00:00:00Z");
    await updateAction(owner.actor, { workspaceId, actionId: action.id, expectedVersion: action.version, dueAt });
    expect(await hasIncomingWorldHandoff(partner.actor, workspaceId, partner.memberId)).toBe(false);
    await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
      .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(await current()).toMatchObject({ dueAt, assigneeMemberId: owner.memberId });
    expect((await readWorldInbox(partner.actor, workspaceId)).items)
      .toMatchObject([{ id: sent.id, status: "stale", actionDue: dueAt.toISOString() }]);
  });

  it("rejects stale timestamps even when versions match and redacts inaccessible work", async () => {
    const { workspaceId, owner, partner, observer, offer, action } = await fixture();
    await expect(commandWorldInbox(observer.actor, workspaceId, offer)).rejects.toMatchObject({ status: 409 });
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    const updated = await updateAction(owner.actor, { workspaceId, actionId: action.id, status: "IN_PROGRESS" });
    expect(updated.version).toBe(action.version);
    await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
      .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect((await readWorldInbox(partner.actor, workspaceId)).items).toMatchObject([{ status: "stale" }]);
    await prisma.action.update({ where: { id: action.id }, data: { isPrivate: true, status: "DRAFT" } });
    expect((await readWorldInbox(partner.actor, workspaceId)).items)
      .toMatchObject([{ status: "stale", body: "", actionTitle: null, actionDue: null, actionId: null }]);
    await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
      .rejects.toMatchObject({ status: 404, code: "HANDOFF_TASK_UNAVAILABLE" });
    const current = await readWorld(partner.actor, workspaceId, { watch: sent.id });
    expect(current.inbox.items).toMatchObject([{ id: sent.id, actionId: null }]);
    await expect(commandWorldInbox(owner.actor, workspaceId, { ...offer, requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("invalidates an open handoff even when a newer conversation is still visible", async () => {
    const { workspaceId, owner, partner, observer, offer } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    const signal = () => worldInboxSignal(owner.actor, workspaceId, sent.id);
    expect(await signal()).toMatchObject({ event: sent.id, chat: false, watchExpired: false });
    expect(await worldInboxSignal(observer.actor, workspaceId, sent.id)).toMatchObject({ event: null, watchExpired: true });

    const newer = await commandWorldInbox(observer.actor, workspaceId, {
      kind: "CHAT", requestId: randomUUID(), recipientId: owner.memberId, body: "Next pickup?",
    });
    expect(await signal()).toMatchObject({ event: newer.id, chat: true, watchExpired: false });
    const history = () => readWorldUpdate(owner.actor, workspaceId, {
      part: "inbox", peerId: partner.memberId, before: sent.id, watch: sent.id,
    });
    expect((await history()).changes.inbox?.items).toEqual([]);
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
    expect(await signal()).toMatchObject({ event: newer.id, chat: true, watchExpired: true });
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: true } });
    expect(await signal()).toMatchObject({ event: newer.id, watchExpired: true });
    await expect(readWorld(owner.actor, workspaceId, { peerId: partner.memberId, watch: sent.id }))
      .rejects.toMatchObject({ status: 404 });
    await expect(history()).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect((await readWorld(owner.actor, workspaceId)).inbox.items).toMatchObject([{ id: newer.id }]);
    expect(await worldInboxSignal(partner.actor, workspaceId, sent.id)).toMatchObject({ event: null, watchExpired: true });
    await expect(worldInboxSignal(owner.actor, workspaceId, "invalid")).rejects.toMatchObject({ status: 400 });
  });

  it("blocks elevated and non-human identities and never restores authority to an old seat", async () => {
    const { workspaceId, owner, partner, offer, action, current } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    for (const actor of [
      { ...owner.actor, user: { ...owner.actor.user, isSupportAccount: true } },
      { ...owner.actor, user: { ...owner.actor.user, globalRole: "OPERATOR" as const } },
      { kind: "agent" as const, authProvider: "credential" as const, label: "automation", workspaceIds: [workspaceId] },
    ]) {
      await expect(readAssignmentNote(actor, workspaceId, action.id)).rejects.toMatchObject({ status: 403 });
      await expect(readWorldInbox(actor, workspaceId)).rejects.toMatchObject({ status: 403 });
      await expect(commandWorldInbox(actor, workspaceId, offer)).rejects.toMatchObject({ status: 403 });
    }
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    await expect(readWorldInbox(owner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
    expect((await readWorldInbox(partner.actor, workspaceId)).items).toEqual([]);
    expect(await worldInboxSignal(partner.actor, workspaceId, sent.id)).toMatchObject({ event: null, watchExpired: true });
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: true } });
    await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
      .rejects.toMatchObject({ code: "OFFER_STALE" });
    expect((await readWorldInbox(owner.actor, workspaceId)).items).toEqual([]);
    expect(await current()).toEqual(action);
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(readWorldInbox(owner.actor, workspaceId)).rejects.toMatchObject({ status: 404 });
    await expect(commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id)))
      .rejects.toMatchObject({ status: 404 });
  });

  it("distinguishes checklist instructions from progress across multiple accepted handoffs", async () => {
    const { owner, partner, workspaceId } = await fixture();
    const ids = new Map<string, boolean>();
    for (const edit of ["add", "rename", "delete", "progress"]) {
      const action = await createAction(owner.actor, {
        workspaceId, assigneeMemberId: owner.memberId, title: "Review the proof", isPrivate: false,
      });
      const actionId = action.id;
      const add = (title: string) => createActionChecklistItem(owner.actor, { workspaceId, actionId, title });
      const item = await add("Check the first proof");
      const current = await getAction(owner.actor, { workspaceId, actionId });
      const offer = await commandWorldInbox(owner.actor, workspaceId, {
        requestId: randomUUID(), kind: "OFFER", actionId, expectedVersion: current.version, recipientId: partner.memberId,
        expectedUpdatedAt: current.updatedAt.toISOString(), body: "Please check before noon.",
      });
      await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", offer.id));
      const note = () => readAssignmentNote(partner.actor, workspaceId, actionId);
      expect((await note())?.taskEdited).toBe(false);
      const target = { workspaceId, checklistItemId: item.id };
      if (edit === "add") await add("Check the second proof");
      if (edit === "rename") await updateActionChecklistItem(owner.actor, { ...target, title: "Check the revised proof" });
      if (edit === "delete") await deleteActionChecklistItem(owner.actor, target);
      if (edit === "progress") {
        await updateActionChecklistItem(partner.actor, { ...target, completed: true });
        await updateActionChecklistItem(owner.actor, { ...target, title: item.title });
      }
      const changed = edit !== "progress";
      expect((await note())?.taskEdited).toBe(changed);
      ids.set(actionId, changed);
    }
    const { items } = await readWorldInbox(owner.actor, workspaceId, { peerId: partner.memberId });
    expect(items).toHaveLength(8);
    for (const item of items) expect(!!item.taskEdited).toBe(ids.get(item.actionId!));
    expect(JSON.stringify(items)).not.toContain("Check the ");
  });

  it("recovers only the current assignment's note after edits and reassignment", async () => {
    const { admin, owner, partner, observer, workspaceId, action, offer, current } = await fixture();
    const task = { workspaceId, actionId: action.id };
    const read = () => readAssignmentNote(partner.actor, workspaceId, action.id);
    const transfer = async (body: string) => {
      const row = await current();
      const sent = await commandWorldInbox(owner.actor, workspaceId, {
        ...offer, requestId: randomUUID(), expectedVersion: row.version, expectedUpdatedAt: row.updatedAt.toISOString(), body,
      });
      await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id));
    };
    const assign = async (assigneeMemberId: string) => updateAction(admin.actor, {
      ...task, expectedVersion: (await current()).version, assigneeMemberId,
    });
    await transfer(offer.body);
    const history = async () => (await readWorldInbox(partner.actor, workspaceId, { peerId: owner.memberId })).items;
    expect(await read()).toMatchObject({ taskEdited: false });
    await updateAction(partner.actor, { ...task, status: "IN_PROGRESS" });
    expect(await read()).toMatchObject({ taskEdited: false });
    expect((await history()).some(row => row.taskEdited)).toBe(false);
    await updateAction(partner.actor, { ...task, expectedVersion: (await current()).version, bodyMd: "Updated quantity" });
    const summary = await readWorldTask(partner.actor, workspaceId, action.id);
    expect(summary.hasPrivateNote).toBe(true);
    expect(JSON.stringify(summary)).not.toContain(offer.body);
    expect((await getAction(partner.actor, task)).hasPrivateNote).toBeUndefined();
    const note = await read();
    expect(note).toMatchObject({ body: offer.body, actionId: action.id, version: summary.version, updatedAt: summary.updatedAt });
    expect(note?.taskEdited).toBe(true);
    const edited = await history();
    expect(edited).toMatchObject([{ kind: "OFFER", taskEdited: true }, { kind: "ACCEPT", taskEdited: true }]);
    expect(JSON.stringify(edited)).not.toContain("Updated quantity");
    expect(note?.author).toMatch(/ #[0-9a-f]{10}$/);
    for (const other of [owner, observer, admin]) {
      expect(await readAssignmentNote(other.actor, workspaceId, action.id)).toBeNull();
      expect((await readWorldTask(other.actor, workspaceId, action.id)).hasPrivateNote).toBe(false);
    }
    await assign(owner.memberId);
    expect(await read()).toBeNull();
    await assign(partner.memberId);
    expect(await read()).toBeNull();
    await assign(owner.memberId);
    await transfer("");
    expect(await read()).toBeNull();
    await assign(owner.memberId);
    await transfer("Only the newer offer");
    expect(await read()).toMatchObject({ body: "Only the newer offer", taskEdited: false });
    await updateAction(partner.actor, { ...task, status: "COMPLETED", completedVia: "The shipment was collected." });
    expect(await read()).toBeNull();
  });

  it.each(["owner", "partner"] as const)("retires the task note on %s membership replacement", async role => {
    const team = await fixture();
    const { workspaceId, owner, partner, action, offer } = team;
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id));
    const read = () => readAssignmentNote(partner.actor, workspaceId, action.id);
    expect((await read())?.body).toBe(offer.body);
    vi.stubEnv("CORGTEX_WORLD", "0");
    await expect(read()).rejects.toMatchObject({ status: 404 });
    vi.stubEnv("CORGTEX_WORLD", "1");
    const where = { id: team[role].memberId };
    await prisma.member.update({ where, data: { isActive: false } });
    if (role === "owner") expect(await read()).toBeNull();
    else await expect(read()).rejects.toMatchObject({ status: 403 });
    await prisma.member.update({ where, data: { isActive: true } });
    expect(await read()).toBeNull();
    expect((await readWorldTask(partner.actor, workspaceId, action.id)).hasPrivateNote).toBe(false);
  });

  it("pins older offers without jumping over history when a conversation grows", async () => {
    const { workspaceId, owner, partner, observer, offer } = await fixture();
    const sent = await commandWorldInbox(owner.actor, workspaceId, offer);
    // Leave room for later chat and a new acceptance on the latest page.
    const { createdAt } = await prisma.worldInboxEvent.update({
      where: { id: sent.id }, data: { createdAt: new Date(Date.now() - 300_000) },
    });
    await prisma.worldInboxEvent.createMany({ data: Array.from({ length: 105 }, (_, i) => ({
      workspaceId, senderId: partner.memberId, recipientId: owner.memberId, senderEpoch: 0, recipientEpoch: 0,
      kind: "CHAT", body: String(i), requestId: randomUUID(), createdAt: new Date(createdAt.getTime() + (i + 1) * 1000),
    })) });
    await commandWorldInbox(observer.actor, workspaceId, {
      kind: "CHAT", requestId: randomUUID(), recipientId: owner.memberId, body: "Other thread",
    });
    const page = await readWorldInbox(owner.actor, workspaceId, { peerId: partner.memberId });
    expect(await hasIncomingWorldHandoff(partner.actor, workspaceId, partner.memberId)).toBe(true);
    expect(await hasIncomingWorldHandoff(owner.actor, workspaceId, owner.memberId)).toBe(false);
    expect(await hasIncomingWorldHandoff(observer.actor, workspaceId, partner.memberId)).toBe(false);
    expect(page.items).toHaveLength(101);
    expect(page.items[0]).toMatchObject({ id: sent.id, status: "pending" });
    expect(page.items[1].body).toBe("5");
    expect(page.hasMore).toBe(true);
    const older = await readWorldInbox(owner.actor, workspaceId, { peerId: partner.memberId, before: page.nextBefore! });
    expect(older.hasMore).toBe(false);
    expect(older.items.map(row => row.body)).toEqual([offer.body, "0", "1", "2", "3", "4"]);
    const receipt = await commandWorldInbox(partner.actor, workspaceId, reply("ACCEPT", sent.id));
    const latest = await readWorldInbox(partner.actor, workspaceId, { peerId: owner.memberId });
    expect(latest.items).toHaveLength(100);
    expect(latest.items.some(item => item.id === sent.id)).toBe(false);
    expect(latest.items.at(-1)).toMatchObject({
      id: receipt.id, kind: "ACCEPT", offerId: sent.id, body: "",
      acceptedNote: { body: offer.body, createdAt: createdAt.toISOString() },
    });
    expect(JSON.stringify(await readMemberHandoffs(partner.actor, workspaceId, partner.memberId))).not.toContain(offer.body);
    expect(JSON.stringify(await readWorldInbox(observer.actor, workspaceId))).not.toContain(offer.body);
    const earlier = await readWorldInbox(partner.actor, workspaceId, { peerId: owner.memberId, before: latest.nextBefore! });
    expect(earlier.items.map(row => row.body)).toEqual([offer.body, "0", "1", "2", "3", "4", "5"]);
  });
});
