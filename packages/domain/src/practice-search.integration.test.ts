import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, runWithMcpOrigin, runWithSupportOrigin } from "@corgtex/shared";
import * as access from "./module-access";
import { searchPractices } from "./practice-search";
import type { PracticeSetup, PracticeStep } from "./practice-types";
import { listPractices, runWithPracticeClock, submitPractice } from "./practices";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

const instant = "2027-06-02T09:00:00.000Z";
const endsAt = "2027-06-05T14:00:00.000Z";
type Person = Awaited<ReturnType<typeof seedCommitmentOrganizations>>[number]["owner"];

async function fixture() {
  const [group] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, partner, owner, admin } = group;
  const find = (person: Person, query = "", page = 1) =>
    searchPractices(person.actor, workspaceId, { query, page });
  const step = (who: Person, caseId: string, expectedVersion: number, action: PracticeStep) =>
    submitPractice(who.actor, workspaceId, { caseId, expectedVersion, requestId: randomUUID(), step: action });
  const open = (input: Partial<PracticeSetup> = {}, caseId: string = randomUUID()) => step(admin, caseId, 0, {
    kind: "OPEN", title: "Repair café", method: "SHIFT", terms: "Work on Saturday",
    source: "Reunión de socios", fallback: "Keep the desk closed", endsAt, leadId: owner.memberId,
    eligibleIds: [partner.memberId], ...input,
  });
  return { ...group, find, step, open };
}

beforeEach(() => {
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("searching current practices", () => {
  it("detects a thirteenth result moving ahead of the first page between reads", () =>
    runWithPracticeClock(instant, async () => {
      const { observer, partner, find, step, open } = await fixture();
      const ids = Array.from({ length: 13 }, (_, i) => "20000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"));
      for (const caseId of ids) await open({}, caseId);
      const query = "repair cafe";
      const first = await find(observer, query);
      expect(first.revision).toMatch(/^[0-9a-f]{64}$/);
      expect(first.items.map(item => item.caseId)).toEqual(ids.slice(0, 12));
      await open({ title: "Unrelated shift" });
      const next = await runWithPracticeClock("2027-06-02T10:00:00.000Z", () => find(observer, "  CAFÉ  repair  ", 2));
      expect(next.revision).toBe(first.revision);
      expect(next.items.map(item => item.caseId)).toEqual([ids[12]]);
      expect((await find(partner, query)).revision).not.toBe(first.revision);
      expect((await find(observer, "repair")).revision).not.toBe(first.revision);

      await step(partner, ids[12], 1, { kind: "CLAIM" });
      const moved = await find(observer, query, 2);
      expect(moved.total).toBe(first.total);
      expect(moved.items.map(item => item.caseId)).toEqual([ids[11]]);
      expect(moved.revision).not.toBe(first.revision);
      const restarted = await find(observer, query);
      expect(restarted.revision).toBe(moved.revision);
      expect(restarted.items[0].caseId).toBe(ids[12]);
      expect(new Set([...restarted.items, ...moved.items].map(item => item.caseId))).toEqual(new Set(ids));
    }));

  it("filters across batches before pagination and counts all in-force matches, including the next page", () =>
    runWithPracticeClock(instant, async () => {
      const { workspaceId, admin, partner, observer, find, step, open } = await fixture();
      const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
      await open({ title: "Other shift" }, id(1));
      const first = await prisma.practiceTurn.findFirstOrThrow({ where: { workspaceId, caseId: id(1) } });
      await prisma.practiceTurn.createMany({ data: Array.from({ length: 50 }, (_, n) => ({
        ...first, caseId: id(n + 2), actorMemberId: admin.memberId, requestId: randomUUID(),
        step: first.step!, state: first.state!, epochs: first.epochs!,
      })) });
      const earlier = "2027-06-04T14:00:00.000Z";
      await open({ endsAt: earlier }, id(52));
      const active = Array.from({ length: 13 }, (_, n) => id(n + 53));
      for (const caseId of active) {
        await open({}, caseId);
        await step(partner, caseId, 1, { kind: "CLAIM" });
      }
      const query = "  CAFE reunión CLOSED saturday  ";
      const page = await find(observer, query);
      expect(page).toMatchObject({ query: query.trim(), page: 1, total: 14, activeTotal: 13, hasMore: true, now: instant, nextChangeAt: earlier });
      expect(page.items.map(r => r.caseId)).toEqual(active.slice(0, 12));
      const next = await find(observer, query, 2);
      expect(next).toMatchObject({ page: 2, total: 14, activeTotal: 13, hasMore: false });
      expect(next.items).toMatchObject([
        { caseId: active[12], applies: "TERMS", owner: partner.actor.user.displayName, signal: null },
        { caseId: id(52), applies: "FALLBACK", phase: "OPEN", owner: null },
      ]);
      expect(await find(observer, query, 3)).toMatchObject({ total: 14, activeTotal: 13, hasMore: false, items: [] });
      expect((await find(observer)).total).toBe(65);
      expect((await find(partner, query, 2)).items.map(r => r.signal)).toEqual(["MINE", "CLAIM"]);
      expect(await find(observer, "unrelated")).toMatchObject({ total: 0, activeTotal: 0, items: [] });
    }));

  it("uses current terms and status only, without searching the audit trail or serializing identities", () =>
    runWithPracticeClock(instant, async () => {
      const { workspaceId, owner, partner, observer, find, step, open } = await fixture();
      const { caseId } = await open({ method: "CONSENT", terms: "Move collection to noon" });
      await step(partner, caseId, 1, { kind: "RESPOND", choice: "BLOCK", evidence: "Misses the last bus" });
      expect((await find(observer)).items[0]).toMatchObject({ signal: "BLOCKED", phase: "OPEN", applies: "FALLBACK" });
      expect((await find(owner)).items[0].signal).toBe("REVISE");
      await step(owner, caseId, 2, { kind: "REVISE", terms: "An earlier start", evidence: "Access request" });
      expect((await find(partner)).items[0].signal).toBe("RESPOND");
      await step(partner, caseId, 3, { kind: "RESPOND", choice: "YES", evidence: "I can attend" });
      await step(owner, caseId, 4, { kind: "DECIDE", evidence: "Temporary exception" });
      for (const query of ["noon", "last bus", "exception", "attend"]) expect((await find(observer, query)).total).toBe(0);
      await prisma.user.update({ where: { id: owner.actor.user.id }, data: { displayName: owner.actor.user.email } });
      const result = await find(observer, "earlier");
      expect(result.items[0]).toMatchObject({ signal: null, phase: "ACTIVE", applies: "TERMS", lead: expect.stringMatching(/^#/) });
      const json = JSON.stringify(result);
      expect(json).not.toMatch(/@example\.test|evidence|requestId|epochs|eligibleIds|decisions|issuerId/);
      expect(json).not.toContain(owner.memberId);
      await runWithPracticeClock(endsAt, async () => {
        const expired = await find(observer, "earlier");
        expect(expired.revision).not.toBe(result.revision);
        const linked = (await listPractices(observer.actor, workspaceId, { caseId })).items[0];
        expect(expired.activeTotal).toBe(0);
        expect(expired.nextChangeAt).toBeNull();
        expect(expired.items[0]).toMatchObject({ caseId, version: linked.version, phase: linked.state.phase, applies: "FALLBACK",
          fallback: linked.state.fallback, signal: null });
        expect(expired.items[0].phase).toBe("EXPIRED");
      });
    }));

  it("preserves stopped and declined records without ranking either as binding", () =>
    runWithPracticeClock(instant, async () => {
      const { owner, partner, observer, find, step, open } = await fixture();
      const { caseId: shift } = await open();
      await step(partner, shift, 1, { kind: "CLAIM" });
      await step(owner, shift, 2, { kind: "STOP", evidence: "Desk closed" });
      const { caseId: ballot } = await open({ method: "BALLOT", rule: "MAJORITY" });
      await step(partner, ballot, 1, { kind: "RESPOND", choice: "NO", evidence: "Room in use" });
      await step(owner, ballot, 2, { kind: "DECIDE", evidence: "Below threshold" });
      const result = await find(observer, "repair");
      expect(result.activeTotal).toBe(0);
      expect(result.nextChangeAt).toBeNull();
      expect(result.items.find(item => item.caseId === ballot)?.rule).toBe("MAJORITY");
      expect(result.items.find(item => item.caseId === shift)).not.toHaveProperty("rule");
      expect(result.items.map(r => r.phase).sort()).toEqual(["DECLINED", "STOPPED"]);
      for (const item of result.items) expect(item).toMatchObject({ applies: "FALLBACK", owner: null, signal: null });
    }));

  it("shows the advice limit and current quote without including evidence in search results", () =>
    runWithPracticeClock(instant, async () => {
      const { owner, partner, find, step, open } = await fixture();
      const { caseId } = await open({ method: "ADVICE", ceilingCents: 30_000 });
      expect((await find(owner)).items[0]).toMatchObject({ signal: "QUOTE", ceilingCents: 30_000 });
      await step(owner, caseId, 1, { kind: "QUOTE", amountCents: 27_000, recurring: false, evidence: "Vendor reference" });
      const [item] = (await find(partner)).items;
      expect(item).toMatchObject({ signal: "ADVISE", amountCents: 27_000, ceilingCents: 30_000, applies: "FALLBACK" });
      expect(item).not.toHaveProperty("rule");
      expect(JSON.stringify(item)).not.toContain("Vendor reference");
      expect(item.quoteRevision).toBe(1);
      await step(partner, caseId, 2, { kind: "ADVISE", evidence: "First response" });
      await step(owner, caseId, 3, { kind: "QUOTE", amountCents: 27_000, recurring: false, evidence: "New scope" });
      const [replacement] = (await find(partner)).items;
      expect(replacement).toMatchObject({ quoteRevision: 2, amountCents: 27_000, version: 4, signal: "ADVISE" });
      expect(JSON.stringify(replacement)).not.toMatch(/Vendor reference|First response|New scope/);
    }));

  it("rechecks mandate epochs after reinstatement, including the person named as the lead", () =>
    runWithPracticeClock(instant, async () => {
      const { owner, partner, observer, find, step, open } = await fixture();
      const { caseId } = await open({ eligibleIds: [partner.memberId, observer.memberId] });
      await step(partner, caseId, 1, { kind: "CLAIM" });
      const covered = await find(observer);
      expect(covered.activeTotal).toBe(1);
      async function reinstate(who: Person) {
        const where = { id: who.memberId };
        await prisma.member.update({ where, data: { isActive: false } });
        await prisma.member.update({ where, data: { isActive: true } });
      }
      await reinstate(partner);
      const reopened = await find(observer);
      expect(reopened.revision).not.toBe(covered.revision);
      expect(reopened.items[0]).toMatchObject({ version: covered.items[0].version, signal: "CLAIM", phase: "OPEN", owner: null, applies: "FALLBACK" });
      expect((await find(partner)).items[0].signal).toBeNull();
      await reinstate(owner);
      expect((await find(observer)).items[0]).toMatchObject({ signal: "REVIEW", phase: "REVIEW", lead: null, applies: "FALLBACK" });
    }));

  it("rejects outsiders, support identities, machine callers and members who lose access before a read", async () => {
    const { admin, workspaceId, owner, partner, observer, find } = await fixture();
    const [elsewhere] = await seedCommitmentOrganizations(["startup"]);
    const denied = { status: 403 };
    await expect(find(elsewhere.owner)).rejects.toMatchObject(denied);
    await expect(searchPractices({ kind: "agent", authProvider: "bootstrap", label: "bot", workspaceIds: [workspaceId] },
      workspaceId, { query: "" })).rejects.toMatchObject(denied);
    await expect(runWithMcpOrigin({ kind: "agent", workspaceId, id: randomUUID() }, () => find(observer))).rejects.toMatchObject(denied);
    vi.spyOn(access, "resolveSingleModuleAccess").mockResolvedValueOnce("none");
    await expect(find(owner)).rejects.toMatchObject(denied);
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    await expect(find(owner)).rejects.toMatchObject(denied);
    await prisma.user.update({ where: { id: partner.actor.user.id }, data: { isSupportAccount: true } });
    await expect(find(partner)).rejects.toMatchObject(denied);
    await prisma.workspaceSupportGrant.create({ data: {
      workspaceId, userId: observer.actor.user.id, grantedByUserId: admin.actor.user.id, role: "FULL",
    } });
    await expect(runWithSupportOrigin(undefined, () => find(observer))).rejects.toMatchObject(denied);
  });

  it("does not report an empty result when the directory is incomplete", () =>
    runWithPracticeClock(instant, async () => {
      const { observer, workspaceId, find, open } = await fixture();
      const { caseId } = await open();
      await prisma.practiceTurn.updateMany({ where: { workspaceId, caseId }, data: { isCurrent: false } });
      await expect(find(observer, "repair")).rejects.toMatchObject({ status: 409, code: "INVALID_STATE" });
    }));
});
