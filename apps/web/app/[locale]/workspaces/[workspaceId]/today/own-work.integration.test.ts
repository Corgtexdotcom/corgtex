import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { commandWorld, createActionChecklistItem, getAction, listPractices, readClientReplyHistory, readWorldMap, readWorldQuestion, readWorldTask, readWorldUpdate, resolveActionDuplicate, returnActionToDraft, submitAgentFeedback, submitPractice, updateAction } from "@corgtex/domain";
import { readMemberDay } from "@/lib/member-day";
import { publishOwnWork } from "@/lib/own-work";
import { shortageTitle } from "@/lib/shortage-title";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requirePageActor: auth }));
afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
});

it("lets the decision lead publish once for an active mandate and follows the right source after a seat changes", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_WORLD", "0");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const [team, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
  const { workspaceId, owner, admin, partner } = team;
  const caseId = randomUUID();
  const submit = (person: typeof owner, expectedVersion: number, step: Parameters<typeof submitPractice>[2]["step"]) =>
    submitPractice(person.actor, workspaceId, { caseId, requestId: randomUUID(), expectedVersion, step });
  await submit(admin, 0, { kind: "OPEN", method: "CONSENT", title: "Pickup", source: "Roster", terms: "Gate B",
    fallback: "Gate A", leadId: owner.memberId, eligibleIds: [partner.memberId],
    endsAt: new Date(Date.now() + 3600000).toISOString() });
  const request = {
    workspaceId, memberId: owner.memberId, requestId: randomUUID(), practice: { caseId, version: 3 },
    title: "Collect crates", bodyMd: "Record the count", dueAt: "",
  };
  auth.mockResolvedValue(owner.actor);
  expect(await publishOwnWork({ ...request, practice: { caseId, version: 1 } })).toEqual({ status: "conflict" });
  await submit(partner, 1, { kind: "RESPOND", choice: "YES", evidence: "Available" });
  await submit(owner, 2, { kind: "DECIDE", evidence: "All agreed" });
  auth.mockResolvedValue(partner.actor);
  expect(await publishOwnWork({ ...request, memberId: partner.memberId })).toEqual({ status: "unavailable" });
  auth.mockResolvedValue(other.owner.actor);
  expect(await publishOwnWork({ ...request, workspaceId: other.workspaceId, memberId: other.owner.memberId }))
    .toEqual({ status: "unavailable" });
  auth.mockResolvedValue(owner.actor);
  expect(await publishOwnWork({ ...request, batchId: randomUUID() })).toEqual({ status: "invalid" });
  const saved = await publishOwnWork(request);
  expect(saved.status).toBe("saved");
  if (saved.status !== "saved") throw new Error("Missing action");
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, practice: undefined })).toEqual({ status: "conflict" });
  const actionId = saved.actionId;
  const action = () => getAction(owner.actor, { workspaceId, actionId, includeTaskSources: true });
  const decision = async () => (await listPractices(owner.actor, workspaceId, { caseId })).items[0];
  const initial = await action();
  expect(initial.taskPractices).toEqual([{ caseId, title: "Pickup", revision: 1, phase: "ACTIVE" }]);
  expect(initial.taskPracticeRevision).toBeTruthy();
  vi.stubEnv("CORGTEX_WORLD", "1");
  const preview = () => readWorldTask(partner.actor, workspaceId, actionId);
  // A prospective assignee opens the live decision to check terms and fallback.
  expect((await preview()).practices).toEqual(initial.taskPractices);
  const tasks = [{ id: actionId, title: request.title, completed: false }];
  expect((await decision()).work).toEqual({ canCreate: true, tasks });
  expect((await listPractices(owner.actor, workspaceId)).items[0].work).toBeUndefined();
  await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
  await expect(preview()).rejects.toMatchObject({ status: expect.toBeOneOf([403, 404]) });
  expect(await decision()).toMatchObject({ state: { phase: "REVIEW" }, work: { canCreate: false, tasks } });
  const changed = await action();
  expect(changed.taskPractices).toEqual([{ caseId, title: "Pickup", revision: 1, phase: "REVIEW" }]);
  expect(changed.taskPracticeRevision).not.toBe(initial.taskPracticeRevision);
  await expect(updateAction(owner.actor, {
    workspaceId, actionId, status: "COMPLETED", completedVia: "Stale agreement", expectedVersion: initial.version,
    completionReview: { updatedAt: initial.updatedAt.toISOString(), practiceRevision: initial.taskPracticeRevision },
  })).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "conflict" });
  expect(await prisma.action.count({ where: { workspaceId, title: request.title } })).toBe(1);
  vi.stubEnv("CORGTEX_PRACTICES", "0");
  expect((await action()).taskPractices).toEqual([]);
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  await returnActionToDraft(admin.actor, { workspaceId, actionId });
  expect((await decision()).work).toBeUndefined();
  expect((await action()).taskPractices).toEqual([]);
});

it("keeps an invited answer open when the mandate expires without a worker or task edit", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const { runWithPracticeClock } = await import("../../../../../../../packages/domain/src/practices");
  const { createAdviceRequest, postDeliberationEntry } = await import("@corgtex/domain");
  const [{ workspaceId, admin, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
  const caseId = randomUUID(), endsAt = new Date(Date.now() + 3600000).toISOString();
  const submit = (person: typeof owner, expectedVersion: number, step: Parameters<typeof submitPractice>[2]["step"]) =>
    submitPractice(person.actor, workspaceId, { caseId, requestId: randomUUID(), expectedVersion, step });
  await submit(admin, 0, { kind: "OPEN", method: "CONSENT", title: "Pickup", source: "Roster", terms: "Gate B",
    fallback: "Gate A", leadId: owner.memberId, eligibleIds: [partner.memberId], endsAt });
  await submit(partner, 1, { kind: "RESPOND", choice: "YES", evidence: "Available" });
  await submit(owner, 2, { kind: "DECIDE", evidence: "Agreed" });
  auth.mockResolvedValue(owner.actor);
  const saved = await publishOwnWork({ workspaceId, memberId: owner.memberId, requestId: randomUUID(),
    practice: { caseId, version: 3 }, title: "Collect produce", bodyMd: "Check the entrance", dueAt: "" });
  if (saved.status !== "saved") throw new Error("Expected a task");
  const { actionId } = saved;
  const request = await createAdviceRequest(owner.actor, { workspaceId, subjectType: "ACTION", subjectId: actionId,
    audienceType: "MEMBERS", memberIds: [partner.memberId], messageMd: "Which entrance?" });
  const read = () => getAction(partner.actor, { workspaceId, actionId, includeTaskSources: true });
  const original = await read();
  const answer = (bodyMd: string, expectedPracticeRevision?: string) => postDeliberationEntry(partner.actor, {
    workspaceId, parentType: "ACTION", parentId: actionId, adviceRequestId: request.id, entryType: "REACTION", bodyMd,
    actionReview: { memberId: partner.memberId, expectedVersion: original.version,
      expectedUpdatedAt: original.updatedAt.toISOString(), expectedPracticeRevision },
  });
  await runWithPracticeClock(endsAt, async () => {
    await expect(answer("Gate B", original.taskPracticeRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
    expect(await prisma.deliberationEntry.count({ where: { adviceRequestId: request.id } })).toBe(0);
    const latest = await read();
    expect(latest.taskPractices?.[0].phase).toBe("EXPIRED");
    expect(await answer("Gate A", latest.taskPracticeRevision)).toMatchObject({ bodyMd: "Gate A" });
    await expect(answer("Gate A", latest.taskPracticeRevision)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await prisma.deliberationEntry.count({ where: { adviceRequestId: request.id } })).toBe(1);
  });
});

it("binds a shared follow-up to one visible lot through retry, paging and withdrawal", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const [team, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
  const { workspaceId, owner, admin } = team;
  auth.mockResolvedValue(owner.actor);
  const definition = { unit: "kits", output: "Checked kits", stages: [{ name: "Inspect" }] };
  const line = { workspaceId, createdByMemberId: admin.memberId, title: "Checks", definition };
  const flow = await prisma.worldFlow.create({ data: { ...line, createdAt: new Date("2020-01-01") } });
  const receive = (supplier: string) => prisma.worldBatch.create({ data: {
    workspaceId, flowId: flow.id, label: "Lot 19", version: 1,
    state: { supplier, stage: 0, status: "active", received: 2, units: 2, scrap: 0, reworks: 0, question: null, proposedUnits: null },
  } });
  const first = await receive("North Mill");
  const second = await receive("South Mill");
  const request = {
    workspaceId, memberId: owner.memberId, batchId: first.id, requestId: randomUUID(),
    title: "Check the mounts", bodyMd: "Ask the inspector about the first pallet.", dueAt: "",
  };
  const saved = await publishOwnWork(request);
  expect(saved.status).toBe("saved");
  if (saved.status !== "saved") throw new Error("Missing follow-up");
  const { actionId } = saved;
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, batchId: second.id })).toEqual({ status: "conflict" });
  expect(await readWorldTask(owner.actor, workspaceId, actionId)).toMatchObject({
    body: request.bodyMd, batches: [{ id: first.id, label: first.label, supplier: "North Mill" }],
  });
  auth.mockResolvedValue(other.owner.actor);
  expect(await publishOwnWork({ ...request, workspaceId: other.workspaceId, memberId: other.owner.memberId }))
    .toEqual({ status: "unavailable" });
  auth.mockResolvedValue(owner.actor);
  await prisma.worldFlow.createMany({ data: Array.from({ length: 64 }, () => line) });
  const open = (batchId: string) => readWorldMap(owner.actor, workspaceId, { batchId, flowPage: 1 });
  expect(await open(first.id)).toMatchObject({ selectedFlowPage: 2, selectedBatch: {
    id: first.id, followUps: [{ id: actionId, title: request.title, completed: false }],
  } });
  expect((await open(second.id)).selectedBatch?.followUps).toBeUndefined();
  const selection = { part: "operations", batchId: first.id, flowPage: 1, receiptPage: 1 };
  expect((await readWorldUpdate(owner.actor, workspaceId, selection)).changes.selectedBatch).toBeNull();
  const focus = () => readWorldUpdate(owner.actor, workspaceId, { ...selection, locateBatch: "1" });
  expect((await focus()).changes).toMatchObject({ selectedFlowPage: 2, selectedBatch: {
    id: first.id, supplier: "North Mill", followUps: [{ id: actionId, completed: false }],
  } });
  await expect(readWorldUpdate(other.owner.actor, other.workspaceId, { ...selection, locateBatch: "1" }))
    .rejects.toMatchObject({ code: "NOT_FOUND" });
  const before = await readWorldTask(owner.actor, workspaceId, actionId);
  const hold = (batchId: string) => commandWorld(admin.actor, workspaceId, {
    memberId: admin.memberId, command: { kind: "hold", batchId, version: 1, question: "Check the seal", requestId: randomUUID() },
  });
  const complete = (expectedBatchRevision?: string) => commandWorld(owner.actor, workspaceId, {
    memberId: owner.memberId, command: { kind: "COMPLETE", actionId, expectedBatchRevision,
      expectedUpdatedAt: before.updatedAt, expectedVersion: before.version, completedVia: "Checked" },
  });
  await hold(second.id);
  expect((await readWorldTask(owner.actor, workspaceId, actionId)).batchRevision).toBe(before.batchRevision);
  await hold(first.id);
  const current = await readWorldTask(owner.actor, workspaceId, actionId);
  expect(current.batchRevision).toBeTruthy();
  expect(current.batchRevision).not.toBe(before.batchRevision);
  expect(current.discussionRevision).toBe(before.discussionRevision);
  await expect(updateAction(owner.actor, {
    workspaceId, actionId, status: "COMPLETED", completedVia: "Stale dialog", expectedVersion: before.version,
    completionReview: { updatedAt: before.updatedAt, batchRevision: before.batchRevision },
  })).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await expect(complete(before.batchRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await expect(complete()).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  vi.stubEnv("CORGTEX_WORLD", "0");
  const detail = () => getAction(owner.actor, { workspaceId, actionId, includeTaskSources: true });
  expect((await detail()).taskBatches).toEqual([]);
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "unavailable" });
  vi.stubEnv("CORGTEX_WORLD", "1");
  await returnActionToDraft(admin.actor, { workspaceId, actionId });
  expect((await open(first.id)).selectedBatch?.followUps).toBeUndefined();
  expect((await focus()).changes.selectedBatch?.followUps).toBeUndefined();
  expect((await detail()).taskBatches).toEqual([]);
});

it("rechecks the earlier lots behind an order even when the final receipt has not changed", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const [{ workspaceId, admin }] = await seedCommitmentOrganizations(["startup"]);
  auth.mockResolvedValue(admin.actor);
  const { id: flowId } = await prisma.worldFlow.create({ data: {
    workspaceId, createdByMemberId: admin.memberId, title: "Receiving",
    definition: { unit: "kits", output: "Kits", stages: [{ name: "Inspect" }] },
  } });
  const submit = (command: object) => commandWorld(admin.actor, workspaceId, {
    memberId: admin.memberId, command: { requestId: randomUUID(), ...command },
  });
  await submit({ kind: "expect", flowId, label: "Lot 19", supplier: "North Mill", units: 125,
    eta: new Date(Date.now() + 3600000).toISOString() });
  const { id: batchId } = await prisma.worldBatch.findFirstOrThrow({ where: { workspaceId, flowId } });
  for (const version of [1, 2]) await submit({ kind: "arrive", batchId, version, units: 45 });
  await submit({ kind: "arrive", batchId, version: 3 });
  const [first, second] = await prisma.worldBatch.findMany({ where: { workspaceId, flowId, id: { not: batchId } } });
  const hold = (id: string) => submit({ kind: "hold", batchId: id, version: 1, question: "Check the seal." });
  await hold(first.id);
  const saved = await publishOwnWork({ workspaceId, memberId: admin.memberId, batchId, requestId: randomUUID(),
    title: "Check the order", bodyMd: "Confirm the remaining holds.", dueAt: "" });
  if (saved.status !== "saved") throw new Error("Missing follow-up");
  const item = await createActionChecklistItem(admin.actor, {
    workspaceId, actionId: saved.actionId, title: "Verify which pallet is on hold",
  });
  const task = () => readWorldTask(admin.actor, workspaceId, saved.actionId);
  const before = await task();
  const step = (expectedBatchRevision?: string) => commandWorld(admin.actor, workspaceId, {
    memberId: admin.memberId, command: { kind: "STEP", actionId: saved.actionId, checklistItemId: item.id,
      expectedVersion: before.version, expectedUpdatedAt: before.updatedAt, expectedBatchRevision },
  });
  const finish = (expectedBatchRevision?: string, reviewed = before) => commandWorld(admin.actor, workspaceId, {
    memberId: admin.memberId, command: { kind: "COMPLETE", actionId: saved.actionId,
      expectedBatchRevision, expectedVersion: reviewed.version, expectedUpdatedAt: reviewed.updatedAt,
      expectedDiscussionRevision: reviewed.discussionRevision, completedVia: "Reviewed the second hold." },
  });
  expect(before.batches?.[0].stock).toMatchObject({ units: 35, order: { expected: 125, received: 125, held: 45 } });
  await submit({ kind: "resolve", batchId: first.id, version: 2, decision: "release", note: "Seal verified." });
  expect((await task()).batches?.[0].stock?.order?.held).toBe(0);
  await expect(finish(before.batchRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await hold(second.id);
  const after = await task();
  expect(after.batches?.[0].stock?.order?.held).toBe(45);
  expect(after.batchRevision).not.toBe(before.batchRevision);
  await expect(step()).rejects.toMatchObject({ status: 409, code: "SOURCE_CHANGED" });
  await expect(step(before.batchRevision)).rejects.toMatchObject({ status: 409, code: "SOURCE_CHANGED" });
  expect((await task()).next?.id).toBe(item.id);
  await expect(finish(before.batchRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  // Only the earlier lot moves. Supplier receipt and remaining holds stay the same.
  const delivery = { destination: "Cedar", eta: new Date(Date.now() + 3600000).toISOString() };
  await submit({ kind: "advance", batchId: first.id, version: 3, units: 35, delivery });
  const sent = await task();
  expect(sent.batches?.[0].stock?.order).toMatchObject({
    received: 125, held: 45, scrap: 10, shipped: 35, delivered: 0, inTransit: 35,
  });
  await expect(finish(after.batchRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  await submit({ kind: "arrive", batchId: first.id, version: 4 });
  const arrived = await task();
  expect(arrived.batches?.[0].stock?.order).toMatchObject({ shipped: 35, delivered: 35, inTransit: 0 });
  await expect(finish(sent.batchRevision)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  // Neither a busy earlier lot nor a busy final receipt may stall the
  // dispatcher or allow a completion with an unchecked balance.
  for (const id of [first.id, batchId]) {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "WorldBatch" WHERE "workspaceId" = ${workspaceId} AND id = ${id} FOR UPDATE`;
      await expect(finish(arrived.batchRevision)).rejects.toMatchObject({ status: 409, code: "SOURCE_CHANGED" });
    }, { timeout: 10000 });
  }
  await step(arrived.batchRevision);
  const checked = await task();
  expect(checked).toMatchObject({ done: 1, total: 1 });
  await finish(checked.batchRevision, checked);
});

it("keeps the exact reply that prompted shared work as the client conversation moves on", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const [{ workspaceId, admin, owner, partner }, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
  const { role } = await prisma.roleAssignment.findFirstOrThrow({
    where: { memberId: owner.memberId, role: { circle: { workspaceId } } }, include: { role: true },
  });
  const desk = { name: "Client desk", circleId: role.circleId, roleId: role.id };
  const flow = await prisma.worldFlow.create({ data: { workspaceId, createdByMemberId: admin.memberId,
    title: "Preview", definition: { finish: "complete", unit: "proofs", output: "Proof", stages: [desk] } } });
  const submit = (command: object) => commandWorld(owner.actor, workspaceId, {
    memberId: owner.memberId, command: { requestId: randomUUID(), ...command },
  });
  await submit({ kind: "receive", flowId: flow.id, label: "Catalogue", supplier: "Gallery", units: 1 });
  const { id: batchId } = await prisma.worldBatch.findFirstOrThrow({ where: { workspaceId, flowId: flow.id } });
  await submit({ kind: "advance", batchId, units: 1, version: 1 });
  const request = { workspaceId, memberId: owner.memberId, batchId, requestId: randomUUID(), replyVersion: 3,
    title: "Check availability", bodyMd: "Report capacity to the desk.", dueAt: "" };
  auth.mockResolvedValue(owner.actor);
  expect(await publishOwnWork({ ...request, batchId: undefined })).toEqual({ status: "invalid" });
  expect(await publishOwnWork({ ...request, replyVersion: 2 })).toEqual({ status: "conflict" });
  const note = "Keep the preview private until Friday.";
  await submit({ kind: "recordClientReply", batchId, version: 2, decision: "update", note });
  auth.mockResolvedValue(other.owner.actor);
  expect(await publishOwnWork({ ...request, workspaceId: other.workspaceId, memberId: other.owner.memberId }))
    .toEqual({ status: "unavailable" });
  auth.mockResolvedValue(owner.actor);
  const saved = await publishOwnWork(request);
  if (saved.status !== "saved") throw new Error("Missing clarification");
  const task = () => readWorldTask(owner.actor, workspaceId, saved.actionId);
  const before = await task();
  await submit({ kind: "recordClientReply", batchId, version: 3, decision: "accepted", note: "Approved the proof." });
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...request, replyVersion: 4 })).toEqual({ status: "conflict" });
  const current = await task();
  expect(current.batches).toMatchObject([{ id: batchId, service: { version: 4, replyVersions: [3] } }]);
  expect(current.batchRevision).not.toEqual(before.batchRevision);
  expect(JSON.stringify(current)).not.toContain(note);
  const work = async () => (await readWorldMap(owner.actor, workspaceId, { batchId, flowPage: 1 })).selectedBatch?.followUps;
  const first = { id: saved.actionId, title: request.title, completed: false, replyVersions: [3] };
  expect(await work()).toEqual([first]);
  // Two creation receipts on a merged task can point at different replies on one request.
  const second = await publishOwnWork({ ...request, replyVersion: 4, requestId: randomUUID() });
  if (second.status !== "saved") throw new Error("Missing signoff task");
  expect(await work()).toEqual(expect.arrayContaining([first, { ...first, id: second.actionId, replyVersions: [4] }]));
  const duplicate = await readWorldTask(owner.actor, workspaceId, second.actionId);
  await resolveActionDuplicate(admin.actor, {
    workspaceId, canonicalId: saved.actionId, duplicateId: second.actionId, confirmDuplicateId: second.actionId,
    expectedCanonicalVersion: current.version, expectedDuplicateVersion: duplicate.version,
  });
  const merged = await task();
  expect(merged.batches).toMatchObject([{ id: batchId, service: { version: 4, replyVersions: [4, 3] } }]);
  expect(merged.batchRevision).not.toEqual(current.batchRevision);
  expect(await work()).toEqual([{ ...first, replyVersions: [4, 3] }]);
  await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
    kind: "COMPLETE", actionId: saved.actionId, expectedVersion: merged.version, expectedUpdatedAt: merged.updatedAt,
    expectedBatchRevision: merged.batchRevision, expectedDiscussionRevision: merged.discussionRevision,
    completedVia: "Room confirmed.",
  } });
  expect(await work()).toEqual([{ ...first, completed: true, replyVersions: [4, 3] }]);
  // The recent list can roll over without removing either contextual link.
  for (let i = 0; i < 7; i++) {
    expect((await publishOwnWork({ ...request, requestId: randomUUID(), replyVersion: undefined,
      title: "Other work " + i })).status).toBe("saved");
  }
  const selected = (await readWorldMap(owner.actor, workspaceId, { batchId, flowPage: 1 })).selectedBatch;
  expect(selected?.followUps).toHaveLength(6);
  expect(selected?.followUps?.some(item => item.id === first.id)).toBe(false);
  expect(selected?.serviceResult?.clientReply?.followUps).toEqual([{ ...first, completed: true, replyVersions: [4] }]);
  const history = await readClientReplyHistory(owner.actor, workspaceId, { clientReplies: batchId, version: 4, page: 1 });
  expect(history.followUps).toEqual([{ ...first, completed: true }]);

  // A question can bury the decision. Only the effective request for changes
  // may be used as a new historical source, at the exact revision reviewed.
  const decision = { ...request, requestId: randomUUID(), replyVersion: 5, reviewedVersion: 7,
    title: "Prepare another proof" };
  const update = (version: number, decision: "changes" | "accepted" | "update") =>
    submit({ kind: "recordClientReply", batchId, version, decision, note: "Client call " + version });
  await update(4, "changes");
  await update(5, "update");
  await update(6, "update");
  expect(await publishOwnWork({ ...decision, replyVersion: undefined })).toEqual({ status: "invalid" });
  expect(await publishOwnWork({ ...decision, replyVersion: 7 })).toEqual({ status: "invalid" });
  expect(await publishOwnWork({ ...decision, replyVersion: 6 })).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...decision, reviewedVersion: 6 })).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...decision, reviewedVersion: undefined })).toEqual({ status: "conflict" });
  const published = await publishOwnWork(decision);
  if (published.status !== "saved") throw new Error("Missing change task");
  const source = await readWorldTask(owner.actor, workspaceId, published.actionId);
  expect(source.batches).toMatchObject([{ id: batchId, service: { version: 7, replyVersions: [5] } }]);
  const offer = await submit({ kind: "OFFER", actionId: source.id, recipientId: partner.memberId,
    expectedVersion: source.version, expectedUpdatedAt: source.updatedAt, body: "Prepare the replacement proof." });
  if (!("id" in offer)) throw new Error("Missing offer");
  const preview = () => readWorldTask(partner.actor, workspaceId, source.id);
  const initial = await preview();
  expect(initial.batchRevision).toBeDefined();
  await update(7, "update");
  expect(await publishOwnWork(decision)).toEqual(published);
  expect(await publishOwnWork({ ...decision, reviewedVersion: 8 })).toEqual({ status: "conflict" });
  await update(8, "accepted");
  await update(9, "update");
  const fresh = { ...decision, requestId: randomUUID(), reviewedVersion: 10 };
  expect(await publishOwnWork(fresh)).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...fresh, replyVersion: 9 })).toEqual({ status: "conflict" });
  expect(await publishOwnWork(decision)).toEqual(published);

  // Approval changed the request, not the Action. The recipient must review
  // the new context before accepting, without seeing the private decision.
  const requestId = randomUUID();
  const accept = (expectedBatchRevision?: string) => commandWorld(partner.actor, workspaceId, {
    memberId: partner.memberId, command: { kind: "ACCEPT", requestId, offerId: offer.id, expectedBatchRevision },
  });
  for (const revision of [undefined, initial.batchRevision]) {
    await expect(accept(revision)).rejects.toMatchObject({ status: 409, code: "SOURCE_CHANGED" });
  }
  expect(await prisma.worldInboxEvent.count({ where: { workspaceId, offerId: offer.id } })).toBe(0);
  const reviewed = await preview();
  expect(reviewed).toMatchObject({ version: initial.version, updatedAt: initial.updatedAt,
    batches: [{ service: { version: 10, replyVersions: [5] } }] });
  expect(JSON.stringify(reviewed)).not.toContain("Client call");
  const receipt = await accept(reviewed.batchRevision);
  await update(10, "update");
  expect(await accept(reviewed.batchRevision)).toEqual(receipt);
  expect(await prisma.action.findUniqueOrThrow({ where: { id: source.id } }))
    .toMatchObject({ assigneeMemberId: partner.memberId, version: source.version + 1 });
  expect(await prisma.worldInboxEvent.count({ where: { workspaceId, offerId: offer.id } })).toBe(1);
  await prisma.roleAssignment.updateMany({ where: { memberId: owner.memberId, roleId: role.id }, data: { expiresAt: new Date(0) } });
  expect(await publishOwnWork(request)).toEqual({ status: "unavailable" });
  expect(await publishOwnWork(decision)).toEqual({ status: "unavailable" });
});

it("opens one shared shortage investigation against the shipped count and preserves dispatch proof", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const [{ workspaceId, admin, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
  const { role } = await prisma.roleAssignment.findFirstOrThrow({
    where: { memberId: owner.memberId, role: { circle: { workspaceId } } }, include: { role: true },
  });
  const dispatch = { name: "Dispatch", circleId: role.circleId, roleId: role.id };
  const line = await prisma.worldFlow.create({ data: { workspaceId, createdByMemberId: admin.memberId,
    title: "Checks", definition: { unit: "kits", output: "Checked kits", stages: [dispatch] } } });
  const submit = (command: object) => commandWorld(owner.actor, workspaceId, {
    memberId: owner.memberId, command: { requestId: randomUUID(), ...command },
  });
  await submit({ kind: "receive", flowId: line.id, label: "Lot 19", supplier: "North Mill", units: 40 });
  const { id: batchId } = await prisma.worldBatch.findFirstOrThrow({ where: { workspaceId, flowId: line.id } });
  await submit({ kind: "advance", batchId, units: 36, version: 1 });
  const shortage = { shipped: 36, received: 33, locale: "en" as const };
  const request = { workspaceId, memberId: owner.memberId, batchId, requestId: randomUUID(), shortage,
    title: shortageTitle(shortage), bodyMd: "Check the pallet count with receiving.", dueAt: "" };
  auth.mockResolvedValue(owner.actor);
  expect(await publishOwnWork(request)).toEqual({ status: "conflict" });
  const proof = "Private delivery reference";
  await submit({ kind: "recordDeliveryProof", batchId, version: 2, note: proof });
  const stored = await prisma.worldBatch.findUniqueOrThrow({ where: { id: batchId } });
  const report = (counts: typeof shortage) => publishOwnWork({ ...request, shortage: counts, title: shortageTitle(counts) });
  expect(await report({ ...shortage, shipped: 40 })).toEqual({ status: "conflict" });
  for (const received of [-1, 1.5, 36, 37]) expect(await report({ ...shortage, received })).toEqual({ status: "invalid" });
  expect(await publishOwnWork({ ...request, title: "Different count" })).toEqual({ status: "invalid" });
  expect(await publishOwnWork({ ...request, batchId: undefined })).toEqual({ status: "invalid" });
  auth.mockResolvedValue(partner.actor);
  await prisma.roleAssignment.updateMany({ where: { memberId: partner.memberId, roleId: role.id }, data: { expiresAt: new Date(0) } });
  expect(await publishOwnWork({ ...request, memberId: partner.memberId })).toEqual({ status: "unavailable" });
  auth.mockResolvedValue(owner.actor);
  const another = { ...request, requestId: randomUUID() };
  const results = await Promise.all([publishOwnWork(request), publishOwnWork(another)]);
  const saved = results.filter(r => r.status === "saved");
  expect(saved).toHaveLength(1);
  const { actionId } = saved[0];
  const winner = results[0].status === "saved" ? request : another;
  expect(await publishOwnWork(winner)).toEqual(saved[0]);
  expect(await publishOwnWork({ ...winner, bodyMd: "Other issue" })).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "conflict" });
  const task = await readWorldTask(owner.actor, workspaceId, actionId);
  expect(task).toMatchObject({ batches: [{ id: batchId, stock: { units: 36, delivered: true } }] });
  expect(JSON.stringify(task)).not.toContain(proof);
  const open = async () => (await readWorldMap(owner.actor, workspaceId, { batchId, flowPage: 1 })).selectedBatch;
  expect(await open()).toMatchObject({ shortages: [{ id: actionId, title: request.title }], deliveryProofNote: proof });
  await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
    kind: "COMPLETE", actionId, expectedUpdatedAt: task.updatedAt, expectedVersion: task.version,
    expectedBatchRevision: task.batchRevision, expectedDiscussionRevision: task.discussionRevision,
    completedVia: "Receiving found the remaining kits.",
  } });
  expect((await open())?.shortages).toBeUndefined();
  expect((await open())?.followUps).toEqual([{ id: actionId, title: request.title, completed: true }]);
  expect(await prisma.worldBatch.findUnique({ where: { id: batchId } })).toEqual(stored);
  expect(await prisma.worldFlowEvent.count({ where: { workspaceId, batchId } })).toBe(3);
  await prisma.roleAssignment.updateMany({ where: { memberId: owner.memberId, roleId: role.id }, data: { expiresAt: new Date(0) } });
  expect(await publishOwnWork(winner)).toEqual({ status: "unavailable" });
});

it("lets a lone founder publish once, then refuses stale forms after an account switch or departure", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  const { id: workspaceId } = await prisma.workspace.create({
    data: { slug: "first-work-" + randomUUID(), name: "Fictional repair club" },
  });
  const join = async (displayName: string, role: "ADMIN" | "CONTRIBUTOR") => {
    const user = await prisma.user.create({
      data: { email: randomUUID() + "@example.test", displayName, passwordHash: "disabled$fixture" },
      select: { id: true, email: true, displayName: true },
    });
    const member = await prisma.member.create({ data: { workspaceId, role, userId: user.id } });
    return { memberId: member.id, actor: { kind: "user" as const, user } };
  };
  const founder = await join("Ari", "ADMIN");
  auth.mockResolvedValue(founder.actor);
  const request = {
    workspaceId, memberId: founder.memberId, requestId: randomUUID(),
    title: "Confirm Saturday hours", bodyMd: "Check coverage by Friday.", dueAt: "2032-01-02",
  };
  const saved = await publishOwnWork(request);
  expect(saved.status).toBe("saved");
  if (saved.status !== "saved") throw new Error("Missing Action");
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, title: "Changed" })).toEqual({ status: "conflict" });
  const pages = { page: 1, work: 1 };
  const today = await readMemberDay(founder.actor, workspaceId, "today", pages);
  expect(today.tasks).toMatchObject([{ id: saved.actionId, title: request.title, status: "OPEN", due: "2032-01-02T00:00:00.000Z" }]);

  const colleague = await join("Bee", "CONTRIBUTOR");
  const team = await readMemberDay(colleague.actor, workspaceId, "team", pages);
  expect(team.tasks).toMatchObject([{ id: saved.actionId, owner: "Ari" }]);
  expect(JSON.stringify(team)).not.toContain(request.bodyMd);
  auth.mockResolvedValue(colleague.actor);
  const stale = { ...request, requestId: randomUUID() };
  expect(await publishOwnWork(stale)).toEqual({ status: "unavailable" });
  auth.mockResolvedValue(founder.actor);
  await prisma.member.update({ where: { workspaceId, id: founder.memberId }, data: { isActive: false } });
  expect(await publishOwnWork(stale)).toEqual({ status: "unavailable" });
  expect(await prisma.action.findMany({
    where: { workspaceId }, select: { id: true, assigneeMemberId: true, bodyMd: true, isPrivate: true },
  })).toEqual([{ id: saved.actionId, assigneeMemberId: founder.memberId, bodyMd: request.bodyMd, isPrivate: false }]);
});

it("links the publisher to the precise agent review without sharing it or answering it", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_WORLD", "1");
  const { seedCommitmentOrganizations } = await import("../../../../../../../packages/domain/src/testing/commitment-fixtures");
  const { seedWorldAgents } = await import("../../../../../../../scripts/world-agents");
  const [{ workspaceId, admin, partner }, other] = await seedCommitmentOrganizations(["startup", "consultancy"]);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "PAYG_AI" } });
  const circle = await prisma.circle.findFirstOrThrow({ where: { workspaceId } });
  vi.stubEnv("AGENT_KILL_SWITCH", "false");
  const { runId, stepId, agentId, question } = await seedWorldAgents(admin.actor, workspaceId, [circle.id]);
  const request = {
    workspaceId, memberId: admin.memberId, reviewStepId: stepId, requestId: randomUUID(),
    title: "Check the roster", bodyMd: "Record who will cover the next shift", dueAt: "",
  };
  auth.mockResolvedValue(other.admin.actor);
  expect(await publishOwnWork({ ...request, workspaceId: other.workspaceId, memberId: other.admin.memberId }))
    .toEqual({ status: "unavailable" });
  auth.mockResolvedValue(partner.actor);
  expect(await publishOwnWork({ ...request, memberId: partner.memberId })).toEqual({ status: "unavailable" });
  auth.mockResolvedValue(admin.actor);
  expect(await publishOwnWork({ ...request, batchId: randomUUID() })).toEqual({ status: "invalid" });
  const saved = await publishOwnWork(request);
  if (saved.status !== "saved") throw new Error("Expected shared task, got " + saved.status);
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, reviewStepId: undefined })).toEqual({ status: "conflict" });

  const linked = { stepId, name: "Mira", answered: false };
  const detail = { workspaceId, actionId: saved.actionId, includeTaskSources: true };
  expect((await getAction(admin.actor, detail)).taskReviews).toEqual([linked]);
  const peer = await readWorldTask(partner.actor, workspaceId, saved.actionId);
  expect(peer).toMatchObject({ body: request.bodyMd, reviews: [] });
  expect(JSON.stringify(peer)).not.toContain(stepId);
  const source = () => readWorldQuestion(admin.actor, workspaceId, stepId);
  expect((await source()).item).toMatchObject({
    stepId, question, followUps: [{ id: saved.actionId, title: request.title, completed: false }],
  });
  expect(await prisma.agentStep.findUnique({ where: { id: stepId } })).toMatchObject({ humanFeedback: null, status: "PENDING" });

  // Another device answered before a lost publication acknowledgement was retried.
  await submitAgentFeedback(admin.actor, { workspaceId, agentRunId: runId, stepId, feedback: "Mention the new opening hours" });
  expect(await publishOwnWork(request)).toEqual(saved);
  expect(await publishOwnWork({ ...request, title: "New work" })).toEqual({ status: "conflict" });
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "unavailable" });
  expect((await getAction(admin.actor, detail)).taskReviews).toEqual([{ ...linked, answered: true }]);

  await prisma.agentIdentity.update({ where: { id: agentId }, data: { isActive: false } });
  expect((await source()).item).toBeNull();
  expect(await publishOwnWork({ ...request, requestId: randomUUID() })).toEqual({ status: "unavailable" });
  expect(await getAction(admin.actor, detail)).toMatchObject({ bodyMd: request.bodyMd, taskReviews: [] });
  expect(await prisma.action.count({ where: { workspaceId, title: request.title } })).toBe(1);
});
