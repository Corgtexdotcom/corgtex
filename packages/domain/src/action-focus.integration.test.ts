import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { createAction, updateAction } from "./actions";
import { readActionFocus, setActionFocus } from "./action-focus";
import { recordArtifactInputLineage } from "./source-lineage";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

beforeEach(() => { vi.stubEnv("CORGTEX_MEMBER_HOME", "1"); });
afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const { owner, workspaceId } = team;
  const action = await createAction(owner.actor, {
    workspaceId, assigneeMemberId: owner.memberId, isPrivate: false, title: "Open the repair desk",
    bodyMd: "Stored with the task only", dueAt: new Date("2032-01-20T12:00:00Z"),
  });
  return { ...team, action, key: { actionId: action.id, expectedVersion: action.version, expectedUpdatedAt: action.updatedAt.toISOString() } };
}

describe("private focus for assigned actions", () => {
  it("distinguishes matching titles by active readable circle without exposing its ID or private notes", async () => {
    const { workspaceId, owner } = await fixture();
    const circles = await prisma.circle.findMany({ where: { workspaceId }, orderBy: { sortOrder: "asc" } });
    const create = (circleId: string) => createAction(owner.actor, {
      workspaceId, circleId, assigneeMemberId: owner.memberId, title: "Confirm scope", isPrivate: false,
      bodyMd: "Notes for the full card",
    });
    const first = await create(circles[0].id);
    const second = await create(circles[1].id);
    const read = async () => (await readActionFocus(owner.actor, workspaceId)).items;
    const visible = await read();
    expect(visible.find(row => row.id === first.id)?.circleName).toBe(circles[0].name);
    expect(visible.find(row => row.id === second.id)?.circleName).toBe(circles[1].name);
    expect(JSON.stringify(visible)).not.toContain("Notes for the full card");
    expect(JSON.stringify(visible)).not.toContain(circles[0].id);
    // The second circle's label no longer matches its original source receipt.
    await prisma.circle.update({ where: { id: circles[1].id }, data: { name: "Unverified change" } });
    const next = await read();
    expect(next.find(row => row.id === second.id)).toMatchObject({ title: "Confirm scope" });
    expect(next.find(row => row.id === second.id)).not.toHaveProperty("circleName");
    expect(next.find(row => row.id === first.id)?.circleName).toBe(circles[0].name);
  });

  it("preserves a 48-hour reminder and personal moves without changing the shared action", async () => {
    const { owner, workspaceId, key, action } = await fixture();
    const read = () => readActionFocus(owner.actor, workspaceId);
    const move = (placement: Parameters<typeof setActionFocus>[2]["placement"]) =>
      setActionFocus(owner.actor, workspaceId, { ...key, placement });
    const first = await read();
    expect(first.canOrganize).toBe(true);
    expect(first.items).toEqual([{ id: action.id, title: action.title, status: "OPEN", version: action.version,
      updatedAt: action.updatedAt.toISOString(), due: "2032-01-20T12:00:00.000Z", placement: "NORMAL", remindAt: null }]);
    const { remindAt, now } = await move("REMIND");
    expect(Date.parse(remindAt!) - Date.parse(now)).toBe(48 * 60 * 60 * 1000);
    expect((await read()).items[0]).toMatchObject({ placement: "REMIND", remindAt });
    for (const placement of ["PRIORITY", "BACKLOG", "NORMAL"] as const) {
      await move(placement);
      expect((await read()).items[0]).toMatchObject({ placement, remindAt: null });
    }
    expect(await prisma.actionFocus.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.action.findUnique({ where: { id: action.id } })).toEqual(action);
  });

  it("brings changed work back, rejects stale moves, and never follows a reassignment", async () => {
    const { owner, partner, admin, workspaceId, key } = await fixture();
    await setActionFocus(owner.actor, workspaceId, { ...key, placement: "BACKLOG" });
    for (const other of [partner, admin]) {
      expect((await readActionFocus(other.actor, workspaceId)).items).toEqual([]);
      await expect(setActionFocus(other.actor, workspaceId, { ...key, placement: "NORMAL" })).rejects.toMatchObject({ status: 404 });
    }
    const changed = await updateAction(owner.actor, { ...key, workspaceId, status: "IN_PROGRESS" });
    expect((await readActionFocus(owner.actor, workspaceId)).items[0]).toMatchObject({ status: "IN_PROGRESS", placement: "NORMAL" });
    await expect(setActionFocus(owner.actor, workspaceId, { ...key, placement: "BACKLOG" })).rejects.toMatchObject({ status: 409 });
    const started = { ...key, expectedVersion: changed.version, expectedUpdatedAt: changed.updatedAt.toISOString() };
    await setActionFocus(owner.actor, workspaceId, { ...started, placement: "PRIORITY" });
    const edited = await updateAction(owner.actor, { ...started, workspaceId, title: "Check the volunteer roster" });
    expect((await readActionFocus(owner.actor, workspaceId)).items[0]).toMatchObject({
      title: edited.title, version: edited.version, placement: "NORMAL",
    });
    const latest = { ...key, expectedVersion: edited.version, expectedUpdatedAt: edited.updatedAt.toISOString() };
    await setActionFocus(owner.actor, workspaceId, { ...latest, placement: "REMIND" });
    await updateAction(owner.actor, { ...latest, workspaceId, assigneeMemberId: partner.memberId });
    expect((await readActionFocus(owner.actor, workspaceId)).items).toEqual([]);
    expect((await readActionFocus(partner.actor, workspaceId)).items[0]).toMatchObject({ placement: "NORMAL", remindAt: null });
  });

  it("isolates an assigned task from another workspace where the same person is a member", async () => {
    const { owner, workspaceId, key } = await fixture();
    const [{ workspaceId: other }] = await seedCommitmentOrganizations(["startup"]);
    await prisma.member.create({ data: { workspaceId: other, userId: owner.actor.user.id } });
    await setActionFocus(owner.actor, workspaceId, { ...key, placement: "BACKLOG" });
    expect((await readActionFocus(owner.actor, other)).items).toEqual([]);
    await expect(setActionFocus(owner.actor, other, { ...key, placement: "NORMAL" })).rejects.toMatchObject({ status: 404 });
    expect((await readActionFocus(owner.actor, workspaceId)).items[0].placement).toBe("BACKLOG");
  });

  it("refuses invalid identities and never resumes an old deferral on reinstatement", async () => {
    const { owner, workspaceId, key } = await fixture();
    const read = () => readActionFocus(owner.actor, workspaceId);
    await setActionFocus(owner.actor, workspaceId, { ...key, placement: "BACKLOG" });
    for (const user of [{ isSupportAccount: true }, { globalRole: "OPERATOR" as const }]) {
      await expect(readActionFocus({ ...owner.actor, user: { ...owner.actor.user, ...user } }, workspaceId))
        .rejects.toMatchObject({ status: 403 });
    }
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    await expect(read()).rejects.toMatchObject({ status: 403 });
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: true } });
    expect((await read()).items[0]).toMatchObject({ placement: "NORMAL" });
    vi.stubEnv("CORGTEX_MEMBER_HOME", "0");
    await expect(read()).rejects.toMatchObject({ status: 404 });
    await expect(setActionFocus(owner.actor, workspaceId, { ...key, placement: "PRIORITY" })).rejects.toMatchObject({ status: 404 });
  });

  it("crosses the 100-row proof boundary in due order and withholds unreadable and private actions", async () => {
    const { owner, workspaceId, action } = await fixture();
    const rows = await prisma.$transaction(async tx => {
      const rows = await tx.action.createManyAndReturn({ data: Array.from({ length: 105 }, (_, index) => ({
        workspaceId, title: "Task " + index, status: "OPEN" as const, assigneeMemberId: owner.memberId,
        authorUserId: owner.actor.user.id, isPrivate: index === 0, createdAt: new Date("2031-04-01T09:00:00Z"),
      })) });
      for (const row of rows.filter(row => row.title !== "Task 104")) {
        await recordArtifactInputLineage({ tx, actor: owner.actor, workspaceId, artifact: { kind: "Action", id: row.id },
          content: row, origin: "HUMAN_ORIGINAL", inputs: [] });
      }
      return rows;
    }, { timeout: 30_000 });
    const { items } = await readActionFocus(owner.actor, workspaceId);
    expect(items[0].id).toBe(action.id);
    const visible = rows.filter(row => !row.isPrivate && row.title !== "Task 104");
    expect(items.slice(1).map(item => item.id)).toEqual(visible.map(row => row.id).sort().reverse());
    for (const row of rows.filter(row => row.isPrivate || row.title === "Task 104")) {
      await expect(setActionFocus(owner.actor, workspaceId, {
        actionId: row.id, expectedVersion: row.version, expectedUpdatedAt: row.updatedAt.toISOString(), placement: "BACKLOG",
      })).rejects.toMatchObject({ status: 404 });
    }
  });
});
