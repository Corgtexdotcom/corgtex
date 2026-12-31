import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  commandWorld, createAction, createActionChecklistItem, createAdviceRequest, createProposal, getAction, listAdviceRequestWindow, listDeliberationEntries,
  postDeliberationEntry, readWorldTask, reopenProposal, resolveProposal, returnProposalToDraft, setActionFocus, submitCommitment, updateAction, updateDeliberationEntry,
} from "@corgtex/domain";
import { env, prisma } from "@corgtex/shared";
import { seedCommitmentOrganizations } from "../../../../../../../../packages/domain/src/testing/commitment-fixtures";
import { GET, PATCH, POST } from "./route";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ resolveRequestActor: auth }));
afterEach(() => { vi.unstubAllEnvs(); auth.mockReset(); });

async function fixture() {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  const [{ workspaceId, owner, partner, observer }] = await seedCommitmentOrganizations(["startup"]);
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
  return { workspaceId, actionId, owner, partner, observer, request, version, expectedUpdatedAt: updatedAt.toISOString() };
}

it("compares only published work across handoff, brief edits and restoration in Focus and World", async () => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_COMMITMENTS", "1");
  const [{ workspaceId, owner, partner, admin, observer }] = await seedCommitmentOrganizations(["startup"]);
  const title = "Gallery proof", terms = "Sign off the foil colour";
  const offer = { workspaceId, kind: "OFFER" as const, title, partnerMemberId: partner.memberId, terms: "Private first quote" };
  const { threadId } = await submitCommitment(owner.actor, { ...offer, requestId: randomUUID() });
  await submitCommitment(partner.actor, { workspaceId, threadId, kind: "COUNTER", expectedVersion: 1, requestId: randomUUID(), terms });
  const accepted = await submitCommitment(owner.actor, { workspaceId, threadId, kind: "ACCEPT", expectedVersion: 2, requestId: randomUUID() });
  const actionId = accepted.actionId!;
  await submitCommitment(owner.actor, { ...offer, terms: "Pending alternative", requestId: randomUUID() });
  const task = { workspaceId, actionId };
  const read = async (person: typeof owner) => {
    auth.mockResolvedValue(person.actor);
    const req = new NextRequest(new URL(`/api/workspaces/${workspaceId}/focus/${actionId}`, env.APP_URL));
    const response = await GET(req, { params: Promise.resolve(task) });
    expect(response.status).toBe(200);
    const focus = await response.json();
    const world = await readWorldTask(person.actor, workspaceId, actionId);
    expect(focus.agreement).toEqual(world.agreement);
    for (const privateValue of [offer.terms, "Pending alternative", threadId, partner.memberId]) {
      expect(JSON.stringify([focus, world])).not.toContain(privateValue);
    }
    return focus;
  };
  const same = { titleChanged: false, notesChanged: false, dueAdded: false, assigneeChanged: false, vacant: false };
  expect((await read(owner)).agreement).toEqual(same);
  const assigned = await updateAction(admin.actor, { ...task, expectedVersion: 1, assigneeMemberId: observer.memberId });
  expect((await read(observer)).agreement).toEqual({ ...same, assigneeChanged: true });
  const edited = await updateAction(admin.actor, { ...task, expectedVersion: assigned.version,
    title: "Final proof", bodyMd: "Add a second cover", dueAt: new Date(Date.now() + 86_400_000) });
  const changed = await read(observer);
  expect(changed.agreement).toEqual({ ...same, assigneeChanged: true, titleChanged: true, notesChanged: true, dueAdded: true });
  expect(JSON.stringify(changed)).not.toContain(terms);
  expect((await getAction(observer.actor, task)).taskAgreement).toBeUndefined();
  await updateAction(admin.actor, { ...task, expectedVersion: edited.version, title, bodyMd: terms, dueAt: null });
  expect((await read(observer)).agreement).toEqual({ ...same, assigneeChanged: true });
  vi.stubEnv("CORGTEX_COMMITMENTS", "0");
  expect((await read(observer)).agreement).toBeNull();
});

it("keeps invitations personal and lets another contributor reply after task completion", async () => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { workspaceId, actionId, owner, partner, observer, request, version, expectedUpdatedAt } = await fixture();
  const subject = { workspaceId, subjectType: "ACTION", subjectId: actionId };
  const ask = (memberId: string, messageMd: string) => createAdviceRequest(partner.actor, {
    ...subject, audienceType: "MEMBERS", memberIds: [memberId], messageMd,
  });
  const parent = { workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION" };
  await postDeliberationEntry(partner.actor, { ...parent, bodyMd: "Ready" });
  const before = await (await request("GET")).json();
  const mine = await ask(owner.memberId, "Which keys?");
  const other = await ask(observer.memberId, "Who keeps the spare?");
  const focus = await (await request("GET")).json();
  const world = await readWorldTask(owner.actor, workspaceId, actionId);
  expect(focus.invitations).toEqual({ questions: [{ id: mine.id, text: mine.messageMd }], hasMore: false });
  expect(world.invitations).toEqual(focus.invitations);
  expect((await readWorldTask(observer.actor, workspaceId, actionId)).invitations).toBeNull();
  expect(JSON.stringify([world, focus])).not.toContain(other.messageMd);
  expect(focus.discussionRevision).toBe(before.discussionRevision);
  expect(focus.discussion).toEqual(before.discussion);
  await postDeliberationEntry(owner.actor, { ...parent, bodyMd: "Side door", adviceRequestId: mine.id,
    actionReview: { memberId: owner.memberId, expectedVersion: version, expectedUpdatedAt } });
  const answered = await (await request("GET")).json();
  expect(answered.invitations).toBeNull();
  expect(answered.discussion).toEqual(before.discussion);
  expect((await request("PATCH", { expectedVersion: version, expectedUpdatedAt, status: "COMPLETED",
    expectedDiscussionRevision: before.discussionRevision, completedVia: "Opened the workshop" })).status).toBe(200);
  const task = () => getAction(owner.actor, { workspaceId, actionId });
  const finished = await task();
  const read = () => listAdviceRequestWindow(observer.actor, { ...subject, requestId: other.id });
  expect((await read()).items).toMatchObject([{ id: other.id, status: "ACTIVE" }]);
  const answer = { ...parent, bodyMd: "The caretaker", adviceRequestId: other.id };
  await expect(postDeliberationEntry(observer.actor, { ...answer,
    actionReview: { memberId: observer.memberId, expectedVersion: version, expectedUpdatedAt } }))
    .rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await postDeliberationEntry(observer.actor, { ...answer,
    actionReview: { memberId: observer.memberId, expectedVersion: finished.version, expectedUpdatedAt: finished.updatedAt.toISOString() } });
  expect((await read()).items).toMatchObject([{ id: other.id, status: "COMPLETED" }]);
  expect(await task()).toMatchObject({ status: "COMPLETED", completedVia: "Opened the workshop",
    updatedAt: finished.updatedAt, version: finished.version });
  await expect(ask(observer.memberId, "New request")).rejects.toMatchObject({ code: "INVALID_STATE" });
});

it("shows the same published proposal in Focus and World and withdraws the link when it returns to draft", async () => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { workspaceId, actionId, owner, partner, request, version } = await fixture();
  await prisma.approvalPolicy.create({ data: { workspaceId, subjectType: "PROPOSAL", mode: "CONSENT", decisionWindowHours: 48 } });
  const proposal = await createProposal(partner.actor, {
    workspaceId, title: "Workshop hours", bodyMd: "Open at nine.", isPrivate: false,
  });
  const link = { workspaceId, proposalId: proposal.id };
  await updateAction(partner.actor, { ...link, actionId, expectedVersion: version });
  const check = async (state: string | null) => {
    const expected = state ? {
      id: proposal.id, title: proposal.title, version: proposal.version, state, revision: expect.stringMatching(/^[0-9a-f]{64}$/),
    } : null;
    const task = await (await request("GET")).json();
    expect(task.proposal).toEqual(expected);
    expect((await readWorldTask(owner.actor, workspaceId, actionId)).proposal).toEqual(expected);
    return task.updatedAt;
  };
  const stamp = await check("OPEN");
  await resolveProposal(partner.actor, { ...link, outcome: "ADOPTED", decisionMd: "Start this week." });
  expect(await check("ADOPTED")).toBe(stamp);
  await returnProposalToDraft(partner.actor, link);
  expect(await check(null)).toBe(stamp);
});

it("checks a new decision on the same proposal text before accepting a task result", async () => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { workspaceId, actionId, owner, partner, request, version } = await fixture();
  await prisma.approvalPolicy.create({ data: { workspaceId, subjectType: "PROPOSAL", mode: "CONSENT", decisionWindowHours: 48 } });
  const proposal = await createProposal(partner.actor, {
    workspaceId, title: "Delivery access", bodyMd: "The driver needs a gate pass.", isPrivate: false,
  });
  const link = { workspaceId, proposalId: proposal.id };
  const adopt = (decisionMd: string) => resolveProposal(partner.actor, { ...link, outcome: "ADOPTED", decisionMd });
  await adopt("The dispatcher can issue a pass.");
  await updateAction(partner.actor, { ...link, actionId, expectedVersion: version });
  const before = await (await request("GET")).json();
  const result = {
    expectedVersion: before.version, expectedUpdatedAt: before.updatedAt, expectedDiscussionRevision: before.discussionRevision,
    expectedProposalRevision: before.proposal.revision, completedVia: "Pass issued",
  };
  const complete = (expectedProposalRevision?: string) =>
    request("PATCH", { ...result, status: "COMPLETED", expectedProposalRevision });
  await reopenProposal(partner.actor, link);
  expect((await complete(result.expectedProposalRevision)).status).toBe(409);
  await adopt("Use only passes authorized by the gate attendant.");
  const current = await readWorldTask(owner.actor, workspaceId, actionId);
  expect(current).toMatchObject({ updatedAt: before.updatedAt, version: before.version, discussionRevision: before.discussionRevision,
    proposal: { state: "ADOPTED", version: before.proposal.version } });
  expect(current.proposal?.revision).not.toBe(result.expectedProposalRevision);
  const saveDialog = (proposalRevision?: string) => updateAction(partner.actor, {
    workspaceId, actionId, status: "COMPLETED", completedVia: "Old result", expectedVersion: before.version,
    completionReview: { updatedAt: before.updatedAt, proposalRevision },
  });
  await expect(saveDialog(result.expectedProposalRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await expect(commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
    kind: "COMPLETE", actionId, ...result,
  } })).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  expect((await complete()).status).toBe(409);
  expect((await complete(current.proposal?.revision)).status).toBe(200);
  await expect(saveDialog(current.proposal?.revision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
});

it("rechecks a gate decision before posting a reply, appending notes or recording a step", async () => {
  const { workspaceId, actionId, owner, partner, request, version } = await fixture();
  await prisma.approvalPolicy.create({ data: { workspaceId, subjectType: "PROPOSAL", mode: "CONSENT", decisionWindowHours: 48 } });
  const proposal = await createProposal(partner.actor, {
    workspaceId, title: "Delivery access", bodyMd: "Issue a gate pass.", isPrivate: false,
  });
  const link = { workspaceId, proposalId: proposal.id };
  await updateAction(partner.actor, { ...link, actionId, expectedVersion: version });
  const item = await createActionChecklistItem(owner.actor, { workspaceId, actionId, title: "Verify the driver" });
  const before = await (await request("GET")).json();
  const draft = { expectedVersion: before.version, expectedUpdatedAt: before.updatedAt,
    expectedDiscussionRevision: before.discussionRevision, expectedProposalRevision: before.proposal.revision };
  const reply = { kind: "question", body: "Do we issue a pass?" };
  expect((await request("POST", { ...draft, ...reply, expectedProposalRevision: undefined })).status).toBe(409);
  const check = (expectedProposalRevision?: string) => request("PATCH", {
    expectedVersion: before.version, expectedUpdatedAt: before.updatedAt, checklistItemId: item.id, expectedProposalRevision,
  });
  await returnProposalToDraft(partner.actor, link);
  expect((await request("POST", { ...draft, ...reply })).status).toBe(409);
  expect((await request("PATCH", { ...draft, appendNote: "Issue a pass." })).status).toBe(409);
  expect((await check(before.proposal.revision)).status).toBe(409);
  const fresh = await (await request("GET")).json();
  expect(fresh).toMatchObject({ updatedAt: before.updatedAt, proposal: null, body: before.body, discussion: [],
    checklist: { done: 0, nextId: item.id } });
  expect((await check()).status).toBe(200);
  expect((await check()).status).toBe(409);
  expect((await (await request("GET")).json()).checklist.done).toBe(1);
});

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
  expect((await request("PATCH", { ...done, completedVia: "Doors unlocked" })).status).toBe(409);
  expect((await request("PATCH", { ...done, expectedDiscussionRevision: started.discussionRevision, completedVia: "Doors unlocked" })).status).toBe(200);
  expect((await request("GET")).status).toBe(404);
  expect(await getAction(owner.actor, { workspaceId, actionId })).toMatchObject({ status: "COMPLETED", completedVia: "Doors unlocked" });
});

it("uses the same visible replies as World and leaves the task open until the corrected result is reviewed", async () => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { workspaceId, owner, partner, actionId, version, expectedUpdatedAt, request } = await fixture();
  const finish = (expectedDiscussionRevision: string) => request("PATCH", {
    expectedVersion: version, expectedUpdatedAt, status: "COMPLETED", completedVia: "Proof checked", expectedDiscussionRevision,
  });
  const before = await readWorldTask(owner.actor, workspaceId, actionId);
  const reply = { workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION" };
  for (const bodyMd of ["Ready", "Print proof", "Review needed", "Wrong blue"]) {
    await postDeliberationEntry(partner.actor, { ...reply, bodyMd });
  }
  await postDeliberationEntry(partner.actor, { ...reply, bodyMd: "For the assignee only", targetMemberId: owner.memberId });
  const task = await (await request("GET")).json();
  const world = await readWorldTask(owner.actor, workspaceId, actionId);
  expect(world.discussion.map(entry => entry.body)).toEqual(["Print proof", "Review needed", "Wrong blue"]);
  expect(task.discussionRevision).toBe(world.discussionRevision);
  expect((await finish(before.discussionRevision!)).status).toBe(409);
  expect((await getAction(owner.actor, { workspaceId, actionId })).status).toBe("OPEN");
  expect((await finish(task.discussionRevision)).status).toBe(200);
});

it("does not postpone a question if the thread changed before the reminder was confirmed", async () => {
  const { workspaceId, actionId, owner, partner, request, version, expectedUpdatedAt } = await fixture();
  const thread = { workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION" };
  await postDeliberationEntry(owner.actor, { ...thread, bodyMd: "Which keys?" });
  const { discussionRevision } = await (await request("GET")).json();
  await postDeliberationEntry(partner.actor, { ...thread, bodyMd: "The blue keys." });
  await expect(setActionFocus(owner.actor, workspaceId, {
    actionId, expectedVersion: version, expectedUpdatedAt, expectedDiscussionRevision: discussionRevision, placement: "REMIND",
  })).rejects.toMatchObject({ status: 409 });
  expect(await prisma.actionFocus.count({ where: { actionId } })).toBe(0);
});

it("saves the reviewed instruction to notes once, keeping the discussion and completion separate", async () => {
  const { workspaceId, actionId, owner, partner, request, version, expectedUpdatedAt } = await fixture();
  const thread = { workspaceId, parentType: "ACTION", parentId: actionId };
  const original = { expectedVersion: version, expectedUpdatedAt, appendNote: "Use the side door." };
  expect((await request("PATCH", original)).status).toBe(400);
  const before = await (await request("GET")).json();
  await postDeliberationEntry(partner.actor, { ...thread, entryType: "REACTION", bodyMd: "Confirmed: Use the side door." });
  expect((await request("PATCH", { ...original, expectedDiscussionRevision: before.discussionRevision })).status).toBe(409);
  const current = await (await request("GET")).json();
  const append = { ...original, expectedDiscussionRevision: current.discussionRevision };
  expect((await request("PATCH", append)).status).toBe(200);
  expect((await request("PATCH", append)).status).toBe(409);
  expect(await getAction(owner.actor, { workspaceId, actionId })).toMatchObject({
    status: "OPEN", bodyMd: "Bring keys\n\nUse the side door.",
  });
  expect(await listDeliberationEntries(owner.actor, thread)).toHaveLength(1);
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

it("checks only the next readable step, preserving the task status and checklist author", async () => {
  const { workspaceId, actionId, owner, partner, request } = await fixture();
  const step = (title: string) => createActionChecklistItem(owner.actor, { workspaceId, actionId, title });
  const hidden = await step("Restricted");
  // A record with an invalidated content proof must neither surface nor block the next step.
  await prisma.actionChecklistItem.update({ where: { id: hidden.id }, data: { title: "Changed outside the writer" } });
  const first = await step("Collect keys");
  const next = await step("Open the door");
  const other = await createAction(partner.actor, {
    workspaceId, title: "Prepare the sign", isPrivate: false, assigneeMemberId: owner.memberId,
  });
  const unrelated = await createActionChecklistItem(owner.actor, { workspaceId, actionId: other.id, title: "Find tape" });
  const before = await (await request("GET")).json();
  expect(before.checklist).toEqual({ done: 0, total: 2, next: first.title, nextId: first.id });
  const original = { expectedVersion: before.version, expectedUpdatedAt: before.updatedAt };
  for (const checklistItemId of [next.id, hidden.id, unrelated.id]) {
    expect((await request("PATCH", { ...original, checklistItemId })).status).toBe(409);
  }
  expect((await request("PATCH", { ...original, checklistItemId: first.id, status: "IN_PROGRESS" })).status).toBe(400);
  expect((await request("PATCH", { ...original, checklistItemId: first.id })).status).toBe(200);
  const after = await (await request("GET")).json();
  expect(after.checklist).toEqual({ done: 1, total: 2, next: next.title, nextId: next.id });
  expect((await request("PATCH", { ...original, checklistItemId: next.id })).status).toBe(409);
  const fresh = { expectedVersion: after.version, expectedUpdatedAt: after.updatedAt };
  expect((await request("PATCH", { ...fresh, checklistItemId: first.id })).status).toBe(409);
  expect((await request("PATCH", { ...fresh, checklistItemId: next.id })).status).toBe(200);
  expect((await (await request("GET")).json()).checklist).toEqual({ done: 2, total: 2, next: null, nextId: null });
  expect((await getAction(owner.actor, { workspaceId, actionId })).status).toBe("OPEN");
  expect(await prisma.actionChecklistItem.count({
    where: { workspaceId, actionId, completedAt: { not: null }, completedByUserId: owner.actor.user.id },
  })).toBe(2);
  expect(await prisma.actionChecklistItem.count({
    where: { workspaceId, id: { in: [hidden.id, unrelated.id] }, completedAt: null },
  })).toBe(2);
});

it("rejects drafts based on changed discussion even when the task version and timestamp stay the same", async () => {
  const { workspaceId, actionId, owner, partner, request, version, expectedUpdatedAt } = await fixture();
  const thread = { workspaceId, parentType: "ACTION", parentId: actionId };
  const read = async () => (await request("GET")).json();
  const reply = (expectedDiscussionRevision: string) => request("POST", {
    expectedVersion: version, expectedUpdatedAt, expectedDiscussionRevision, kind: "comment", body: "Proposed setup",
  });
  const empty = await read();
  expect(empty.draftScope).toMatch(/^[a-f0-9]{64}$/);
  expect(empty.discussionRevision).toMatch(/^[a-f0-9]{64}$/);
  expect((await reply("invalid")).status).toBe(400);
  await postDeliberationEntry(partner.actor, {
    ...thread, entryType: "REACTION", bodyMd: "Targeted detail", targetMemberId: owner.memberId,
  });
  expect(await read()).toMatchObject({ discussion: [], discussionRevision: empty.discussionRevision });
  const entry = await postDeliberationEntry(partner.actor, { ...thread, entryType: "REACTION", bodyMd: "Use the lobby." });
  const original = await read();
  expect(original.draftScope).toBe(empty.draftScope);
  expect(original.discussion).toMatchObject([{ body: "Use the lobby.", resolved: false }]);
  expect((await reply(empty.discussionRevision)).status).toBe(409);
  await updateDeliberationEntry(partner.actor, { workspaceId, entryId: entry.id, bodyMd: "The lobby is closed." });
  const changed = await read();
  expect(changed.discussion).toMatchObject([{ id: entry.id, body: "The lobby is closed." }]);
  expect((await reply(original.discussionRevision)).status).toBe(409);
  await prisma.deliberationEntry.delete({ where: { id: entry.id } });
  expect((await reply(changed.discussionRevision)).status).toBe(409);
  const current = await read();
  expect(current.discussion).toEqual([]);
  expect((await reply(current.discussionRevision)).status).toBe(201);
  expect((await reply(current.discussionRevision)).status).toBe(409);
  expect((await read()).discussion).toMatchObject([{ body: "Proposed setup", mine: true }]);
});
