import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandWorld, createAction, getCommitmentThread, submitCommitment, submitPractice } from "@corgtex/domain";
import { prisma } from "@corgtex/shared";
import { seedPracticeDemo } from "../../../packages/domain/src/testing/practice-demo";
import { dayPages, readMemberDay, workPageSize } from "./member-day";

const first = dayPages(null, null);
const title = "Review the library proposal";

beforeEach(() => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_COMMITMENTS", "1");
});
afterEach(() => vi.unstubAllEnvs());

describe("member views across committed records", () => {
  it("signals a live World offer only on its recipient’s Today until the assignment moves", async () => {
    const { team: { workspaceId, owner, partner, observer } } = await seedPracticeDemo();
    vi.stubEnv("CORGTEX_PRACTICES", "0");
    vi.stubEnv("CORGTEX_COMMITMENTS", "0");
    vi.stubEnv("CORGTEX_WORLD", "workspace:" + workspaceId);
    const [task] = (await readMemberDay(owner.actor, workspaceId, "today", first)).tasks;
    const action = await prisma.action.findUniqueOrThrow({ where: { id: task.id } });
    const today = () => readMemberDay(partner.actor, workspaceId, "today", first);
    const before = await today();
    const send = () => commandWorld(owner.actor, workspaceId, { memberId: owner.memberId, command: {
      requestId: randomUUID(), kind: "OFFER", recipientId: partner.memberId, body: "Private pickup details",
      actionId: action.id, expectedVersion: action.version, expectedUpdatedAt: action.updatedAt.toISOString(),
    } });
    const offer = await send();
    if (!("id" in offer)) throw Error("Missing handoff");
    const pending = await today();
    expect(pending).toMatchObject({ incomingHandoff: true, tasks: [], workTotal: 0, total: 0 });
    expect(pending.revision).not.toBe(before.revision);
    for (const detail of [offer.id, task.id, task.title, owner.memberId, "Private pickup details"]) {
      expect(JSON.stringify(pending)).not.toContain(detail);
    }
    for (const person of [owner, observer]) {
      expect(await readMemberDay(person.actor, workspaceId, "today", first)).not.toHaveProperty("incomingHandoff");
    }
    expect(await readMemberDay(partner.actor, workspaceId, "team", first)).not.toHaveProperty("incomingHandoff");
    vi.stubEnv("CORGTEX_WORLD", "workspace:elsewhere");
    expect((await today()).revision).toBe(before.revision);
    vi.stubEnv("CORGTEX_WORLD", "1");
    await commandWorld(owner.actor, workspaceId, { memberId: owner.memberId,
      command: { requestId: randomUUID(), kind: "WITHDRAW", offerId: offer.id } });
    expect((await today()).revision).toBe(before.revision);
    const replacement = await send();
    if (!("id" in replacement)) throw Error("Missing replacement handoff");
    await commandWorld(partner.actor, workspaceId, { memberId: partner.memberId,
      command: { requestId: randomUUID(), kind: "ACCEPT", offerId: replacement.id } });
    const accepted = await today();
    expect(accepted).not.toHaveProperty("incomingHandoff");
    expect(accepted.tasks).toMatchObject([{ id: task.id }]);
  });

  it("exposes a pending negotiation only to its two participants and publishes a single Action on acceptance", async () => {
    const { team: { workspaceId, owner, partner, observer, admin } } = await seedPracticeDemo();
    const mine = await readMemberDay(owner.actor, workspaceId, "today", first);
    const offer = mine.rows.find(row => row.kind === "commitment")!;
    expect(offer).toMatchObject({ title, signal: "REPLY", offer: "COUNTER", isOwner: true, version: 2 });
    expect(mine.tasks.map(task => task.title)).toEqual(["Wednesday handoff"]);
    const other = await readMemberDay(partner.actor, workspaceId, "today", first);
    expect(other.rows).toContainEqual(expect.objectContaining({ id: offer.id, signal: "WAITING", isOwner: false }));
    for (const viewer of [observer, admin]) {
      expect(JSON.stringify(await readMemberDay(viewer.actor, workspaceId, "today", first))).not.toContain(offer.id);
    }
    const before = await readMemberDay(owner.actor, workspaceId, "team", first);
    expect(JSON.stringify(before)).not.toContain(offer.id);
    expect(JSON.stringify(before)).not.toContain(title);
    expect(before.workTotal).toBe(1);

    const command = { workspaceId, requestId: randomUUID(), kind: "ACCEPT" as const,
      threadId: offer.id, expectedVersion: offer.version };
    const accepted = await submitCommitment(owner.actor, command);
    expect(await submitCommitment(owner.actor, command)).toEqual(accepted);
    const after = await readMemberDay(owner.actor, workspaceId, "today", first);
    expect(after.revision).not.toBe(mine.revision);
    expect(after.rows.some(row => row.id === offer.id)).toBe(false);
    expect(after.tasks.filter(task => task.title === title)).toMatchObject([{ id: accepted.actionId }]);
    expect(after.workTotal).toBe(2);
    const peer = await readMemberDay(partner.actor, workspaceId, "today", first);
    expect(peer.rows.some(row => row.id === offer.id)).toBe(false);
    expect(peer.tasks).toEqual([]);
    const shared = await readMemberDay(observer.actor, workspaceId, "team", first);
    expect(shared.tasks.map(task => task.title).sort()).toEqual([title, "Wednesday handoff"]);
    expect(JSON.stringify(shared)).not.toMatch(/12:00–14:00|@example.test|threadId|requestId/);
    expect(await prisma.action.count({ where: { workspaceId, title } })).toBe(1);
  });

  it("distinguishes namesakes across a private link, the shared shift and the action list", async () => {
    const { team: { workspaceId, owner, partner, observer }, cases } = await seedPracticeDemo();
    await prisma.user.update({ where: { id: partner.actor.user.id }, data: { displayName: "Ari Alder" } });
    const mine = await readMemberDay(owner.actor, workspaceId, "today", first);
    const offer = mine.rows.find(row => row.kind === "commitment");
    if (offer?.kind !== "commitment") throw new Error("Missing offer");
    expect(offer.peer).toMatch(/^Ari Alder #[a-f0-9]{10}$/);
    const thread = await getCommitmentThread(owner.actor, workspaceId, offer.id);
    expect(thread.members.find(m => m.id === partner.memberId)?.user.displayName).toBe(offer.peer);
    expect(JSON.stringify(thread)).not.toContain("@example.test");
    await submitPractice(partner.actor, workspaceId, {
      caseId: cases.shift, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" },
    });
    await createAction(partner.actor, { workspaceId, title: "Open the doors", bodyMd: "At noon",
      isPrivate: false, assigneeMemberId: partner.memberId });
    const board = await readMemberDay(observer.actor, workspaceId, "team", first);
    expect(board.rows.find(row => row.id === cases.shift)).toMatchObject({ owner: offer.peer });
    expect(board.tasks.find(task => task.title === "Open the doors")?.owner).toBe(offer.peer);
    const original = board.tasks.find(task => task.title === "Wednesday handoff")?.owner;
    expect(original).toMatch(/^Ari Alder #[a-f0-9]{10}$/);
    expect(original).not.toBe(offer.peer);
    expect(JSON.stringify(board)).not.toContain("@example.test");
  });

  it("excludes private drafts and unrelated work even when they would displace the viewer's actions", async () => {
    const { team: { workspaceId, owner, partner, admin } } = await seedPracticeDemo();
    const baseline = await readMemberDay(admin.actor, workspaceId, "team", first);
    await createAction(owner.actor, { workspaceId, title: "Draft budget", bodyMd: "Private notes", isPrivate: true });
    await submitCommitment(owner.actor, {
      kind: "OFFER", requestId: randomUUID(), workspaceId, partnerMemberId: partner.memberId,
      title: "Private estimate", terms: "Price not settled",
    });
    const unchanged = await readMemberDay(admin.actor, workspaceId, "team", first);
    expect(unchanged.revision).toBe(baseline.revision);
    expect(JSON.stringify(unchanged)).not.toMatch(/Private|Draft budget|Price not settled/);

    const due = new Date("2032-01-01T12:00:00.000Z");
    for (let n = 0; n < workPageSize; n++) {
      await createAction(partner.actor, { workspaceId, title: "Team shift " + n, bodyMd: "See private draft",
        isPrivate: false, assigneeMemberId: partner.memberId, dueAt: new Date(due.getTime() + n * 86_400_000) });
    }
    const mine = await readMemberDay(owner.actor, workspaceId, "today", first);
    expect(mine.tasks.map(task => task.title)).toEqual(["Wednesday handoff"]);
    expect(mine.workTotal).toBe(1);
    const board = await readMemberDay(admin.actor, workspaceId, "team", first);
    expect(board.workTotal).toBe(workPageSize + 1);
    expect(board.workMore).toBe(true);
    expect(board.tasks).toHaveLength(workPageSize);
    expect(board.tasks[0]).toMatchObject({ title: "Team shift 0", due: due.toISOString() });
    expect(JSON.stringify(board)).not.toMatch(/See private draft|Draft budget|Private estimate|@example.test/);
    const next = await readMemberDay(admin.actor, workspaceId, "team", { ...first, work: 2 });
    expect(next.tasks.map(task => task.title)).toEqual(["Wednesday handoff"]);
    expect(next.workMore).toBe(false);
    expect(next.rows).toEqual(board.rows);
  });

  it("changes the handoff on a claim and revocation without carrying an old authorization forward", async () => {
    const { team: { workspaceId, observer, partner, admin }, cases } = await seedPracticeDemo();
    const shared = () => readMemberDay(observer.actor, workspaceId, "team", first);
    const vacant = await shared();
    expect(vacant.rows.map(r => r.id)).not.toContain(cases.consent);
    expect(vacant.rows).toContainEqual(expect.objectContaining({ id: cases.shift, signal: "VACANT", owner: null }));
    await submitPractice(partner.actor, workspaceId, {
      caseId: cases.shift, requestId: randomUUID(), expectedVersion: 1, step: { kind: "CLAIM" },
    });
    const covered = await shared();
    expect(covered.rows).toContainEqual(expect.objectContaining({ id: cases.shift, signal: "COVERED", owner: "Bee Alder" }));
    expect(covered.revision).not.toBe(vacant.revision);
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
    await expect(readMemberDay(partner.actor, workspaceId, "today", first)).rejects.toMatchObject({ status: 403 });
    const reopened = await shared();
    expect(reopened.rows).toContainEqual(expect.objectContaining({ id: cases.shift, signal: "VACANT", owner: null }));
    expect(reopened.revision).not.toBe(covered.revision);
    await prisma.workspaceSupportGrant.create({ data: {
      workspaceId, userId: observer.actor.user.id, grantedByUserId: admin.actor.user.id, role: "FULL",
    } });
    await expect(shared()).rejects.toMatchObject({ status: 403 });
  });
});
