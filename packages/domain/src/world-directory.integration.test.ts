import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { createAction, getAction, updateAction } from "./actions";
import { readActionFocus } from "./action-focus";
import * as modules from "./modules";
import { DigestReadRelease } from "./digest-lineage";
import { captureReadableDirectoryInputs, recordArtifactInputLineage } from "./source-lineage";
import { capturePermissionEpochs, isArtifactPermissionEpochProofCurrent } from "./source-permission-epochs";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";
import { canOpenWorld, completeWorldAction, readWorldDirectory } from "./world-directory";

beforeEach(() => { vi.stubEnv("CORGTEX_WORLD", "1"); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function fixture() {
  const [team] = await seedCommitmentOrganizations(["startup"]);
  const { workspaceId, owner, partner } = team;
  const circle = await prisma.circle.findFirstOrThrow({ where: { workspaceId, sortOrder: 0 } });
  const action = await createAction(partner.actor, {
    workspaceId, title: "Confirm loading bay", bodyMd: "Internal notes", circleId: circle.id,
    assigneeMemberId: owner.memberId, isPrivate: false, dueAt: new Date("2032-02-01T12:00:00Z"),
  });
  return { ...team, circle, action, command: {
    actionId: action.id, expectedVersion: action.version, expectedUpdatedAt: action.updatedAt.toISOString(),
  } };
}

describe("world directory and assignment-backed commands", () => {
  it("checks the exact kind and ID pairs for large batches under both locked and ordinary reads", async () => {
    const [{ workspaceId }] = await seedCommitmentOrganizations(["startup"]);
    const keys = Array.from({ length: 250 }, (_, index) => ({
      kind: index % 2 === 0 ? "Role" : "Member", id: "synthetic-" + index,
    }));
    const proof = await prisma.$transaction(async tx => {
      // Opposite pairs must not be included, even with matching IDs and kinds.
      await capturePermissionEpochs(tx, workspaceId, keys.map(row => ({ ...row, kind: row.kind === "Member" ? "Role" : "Member" })));
      const value = await capturePermissionEpochs(tx, workspaceId, [...keys, keys[0]]);
      expect(value.entries).toHaveLength(keys.length);
      expect(await isArtifactPermissionEpochProofCurrent(workspaceId, value, tx)).toBe(true);
      return value;
    });
    expect(await isArtifactPermissionEpochProofCurrent(workspaceId, proof)).toBe(true);
    const stale = { ...proof, entries: proof.entries.map((row, i) => i === 20 ? { ...row, epoch: "777" } : row) };
    expect(await isArtifactPermissionEpochProofCurrent(workspaceId, stale)).toBe(false);
  });

  it("checks active parents during batched assignment admission and checks them again before release", async () => {
    const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
    const assignment = await prisma.roleAssignment.findFirstOrThrow({ where: { memberId: partner.memberId } });
    const release = new DigestReadRelease(owner.actor, workspaceId);
    const before = await release.captureDirectory("RoleAssignment", [assignment]);
    expect(before.records).toEqual([assignment]);
    await prisma.member.update({ where: { id: partner.memberId }, data: { isActive: false } });
    await expect(release.finish(before.records)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
    const after = await captureReadableDirectoryInputs(owner.actor, workspaceId, "RoleAssignment", [assignment]);
    expect(after?.records).toEqual([]);
  });

  it.each(["Circle", "Role"] as const)("rejects an assignment under an archived %s even with a valid original receipt", async kind => {
    const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
    const assignment = await prisma.roleAssignment.findFirstOrThrow({ where: { memberId: partner.memberId } });
    const role = await prisma.role.findUniqueOrThrow({ where: { id: assignment.roleId } });
    await prisma.$transaction(async tx => {
      const data = { archivedAt: new Date() };
      const row = kind === "Circle" ? await tx.circle.update({ where: { id: role.circleId }, data })
        : await tx.role.update({ where: { id: role.id }, data });
      await recordArtifactInputLineage({ tx, actor: owner.actor, workspaceId, artifact: { kind, id: row.id },
        content: row, origin: "HUMAN_ORIGINAL", inputs: [] });
    });
    const result = await captureReadableDirectoryInputs(owner.actor, workspaceId, "RoleAssignment", [assignment]);
    expect(result?.records).toEqual([]);
    if (kind === "Circle") {
      const roles = await captureReadableDirectoryInputs(owner.actor, workspaceId, "Role", [role]);
      expect(roles?.records).toEqual([]);
    }
  });

  it("withholds unavailable modules and every corresponding foreign ID", async () => {
    const { owner, workspaceId, command } = await fixture();
    const access = vi.spyOn(modules, "resolveAllModuleAccess").mockReturnValue({ actions: "read" });
    const view = await readWorldDirectory(owner.actor, workspaceId);
    expect(view).toMatchObject({ people: [], roles: [], circles: [], viewer: { name: "You" } });
    expect(view.actions[0]).toMatchObject({ assigneeId: null, circleId: null, canComplete: false });
    access.mockReturnValue({});
    expect((await readWorldDirectory(owner.actor, workspaceId)).actions).toEqual([]);
    expect(await canOpenWorld(owner.actor, workspaceId)).toBe(false);
    await expect(completeWorldAction(owner.actor, workspaceId, command)).rejects.toMatchObject({ status: 403 });
  });

  it("projects nested circles, current holders and authored work without exposing unrelated details", async () => {
    const { workspaceId, owner, partner, admin, circle, action } = await fixture();
    const child = await prisma.$transaction(async tx => {
      const row = await tx.circle.create({ data: {
        workspaceId, name: "Night shift", purposeMd: "Dispatch overnight", parentCircleId: circle.id,
      } });
      await recordArtifactInputLineage({ tx, actor: owner.actor, workspaceId, artifact: { kind: "Circle", id: row.id },
        content: row, origin: "HUMAN_ORIGINAL", inputs: [] });
      return row;
    });
    await prisma.roleAssignment.updateMany({ where: { memberId: partner.memberId }, data: { expiresAt: new Date(0) } });
    const actual = await readWorldDirectory(owner.actor, workspaceId);
    expect(await canOpenWorld(owner.actor, workspaceId)).toBe(true);
    expect(actual.workspace).toEqual({ id: workspaceId, name: "Sprout Booking" });
    expect(actual.viewer).toEqual({ id: owner.memberId, name: owner.actor.user.displayName, admin: false });
    expect(actual.people).toHaveLength(5);
    expect(actual.circles).toContainEqual({ id: child.id, name: child.name, parentId: circle.id, purpose: child.purposeMd });
    expect(actual.roles).toHaveLength(2);
    expect(actual.roles.find(item => item.circleId === circle.id)).toMatchObject({
      purpose: "", accountabilities: [expect.stringContaining("reversible experiment")],
    });
    expect(actual.roles.find(item => item.circleId === circle.id)?.memberIds).toContain(owner.memberId);
    expect(actual.roles.flatMap(item => item.memberIds)).not.toContain(partner.memberId);
    expect(actual.actions).toEqual([{ id: action.id, title: action.title, status: "OPEN", due: action.dueAt!.toISOString(),
      version: action.version, updatedAt: action.updatedAt.toISOString(), circleId: circle.id, assigneeId: owner.memberId, canComplete: true }]);
    expect(JSON.stringify(actual)).not.toMatch(/Internal notes|@|practiceEpoch|authorUserId|userId/);
    const other = await readWorldDirectory(admin.actor, workspaceId);
    expect(other.viewer.admin).toBe(true);
    expect(other.actions[0].canComplete).toBe(false);
  });

  it("shares the native Action with Focus and completes it once even with simultaneous submissions", async () => {
    const { owner, partner, admin, workspaceId, command } = await fixture();
    vi.stubEnv("CORGTEX_MEMBER_HOME", "0");
    for (const other of [partner, admin]) {
      await expect(completeWorldAction(other.actor, workspaceId, command)).rejects.toMatchObject({ status: 404 });
    }
    const write = () => completeWorldAction(owner.actor, workspaceId, command);
    const outcomes = await Promise.allSettled([write(), write()]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: { id: command.actionId, status: "COMPLETED" } },
    ]);
    expect(await getAction(owner.actor, { workspaceId, actionId: command.actionId })).toMatchObject({
      status: "COMPLETED", bodyMd: "Internal notes", assigneeMemberId: owner.memberId,
      completedVia: "Marked complete by the assignee in World.",
    });
    expect((await readWorldDirectory(owner.actor, workspaceId)).actions).toEqual([]);
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    expect((await readActionFocus(owner.actor, workspaceId)).items).toEqual([]);
  });

  it("fences lifecycle-only changes, content changes and reassignment", async () => {
    const { owner, partner, workspaceId, command } = await fixture();
    const changed = await updateAction(owner.actor, { workspaceId, ...command, status: "IN_PROGRESS" });
    expect(changed.version).toEqual(command.expectedVersion);
    await expect(completeWorldAction(owner.actor, workspaceId, command)).rejects.toMatchObject({ status: 409 });
    const read = () => readWorldDirectory(owner.actor, workspaceId);
    expect((await read()).actions[0].status).toBe("IN_PROGRESS");
    const edited = await updateAction(owner.actor, { workspaceId, ...command, title: "Confirm bay three" });
    await expect(completeWorldAction(owner.actor, workspaceId, { ...command, expectedUpdatedAt: edited.updatedAt.toISOString() }))
      .rejects.toMatchObject({ status: 409 });
    await updateAction(owner.actor, { workspaceId, actionId: command.actionId, expectedVersion: edited.version,
      assigneeMemberId: partner.memberId });
    await expect(completeWorldAction(owner.actor, workspaceId, command)).rejects.toMatchObject({ status: 404 });
    expect((await read()).actions[0]).toMatchObject({ assigneeId: partner.memberId, canComplete: false });
  });

  it("paginates over the full visible roster and shared work, excluding unknown lineage and private records", async () => {
    const [{ owner, workspaceId, size }] = await seedCommitmentOrganizations(["factory"]);
    const work = await prisma.$transaction(async tx => {
      const rows = await tx.action.createManyAndReturn({ data: Array.from({ length: 107 }, (_, index) => ({
        workspaceId, title: "Batch " + index, status: "OPEN" as const, authorUserId: owner.actor.user.id,
        assigneeMemberId: index === 1 ? null : owner.memberId, isPrivate: index === 0,
      })) });
      for (const row of rows) {
        if (row.title === "Batch 106") continue;
        await recordArtifactInputLineage({ tx, actor: owner.actor, workspaceId,
          artifact: { kind: "Action", id: row.id }, content: row, origin: "HUMAN_ORIGINAL", inputs: [] });
      }
      return rows;
    }, { timeout: 30_000 });
    const actual = await readWorldDirectory(owner.actor, workspaceId);
    expect(actual.people).toHaveLength(size);
    expect(new Set(actual.roles.flatMap(row => row.memberIds))).toEqual(new Set(actual.people.map(row => row.id)));
    expect(actual.actions.map(row => row.id).sort()).toEqual(
      work.filter(row => !row.isPrivate && row.title !== "Batch 106").map(row => row.id).sort());
    expect(actual.actions.find(row => row.title === "Batch 1")).toMatchObject({ assigneeId: null, canComplete: false });
    for (const row of work.filter(row => row.isPrivate || row.title === "Batch 106")) {
      await expect(completeWorldAction(owner.actor, workspaceId, {
        actionId: row.id, expectedVersion: row.version, expectedUpdatedAt: row.updatedAt.toISOString(),
      })).rejects.toMatchObject({ status: 404 });
    }
  });

  it("never joins disabled profiles or unproven circles, and disambiguates names without using addresses", async () => {
    const { owner, partner, admin, observer, workspaceId, circle } = await fixture();
    await prisma.user.update({ where: { id: observer.actor.user.id }, data: { displayName: partner.actor.user.displayName } });
    await prisma.user.update({ where: { id: admin.actor.user.id }, data: { displayName: admin.actor.user.email } });
    await prisma.member.update({ where: { id: owner.memberId }, data: { isActive: false } });
    // The original receipt no longer matches the current circle.
    await prisma.circle.update({ where: { id: circle.id }, data: { name: "Unverified team" } });
    const actual = await readWorldDirectory(partner.actor, workspaceId);
    expect(actual.people).toHaveLength(4);
    const twins = actual.people.filter(row => [partner.memberId, observer.memberId].includes(row.id));
    expect(new Set(twins.map(row => row.name)).size).toBe(2);
    expect(twins.every(row => row.name.startsWith(partner.actor.user.displayName + " #"))).toBe(true);
    expect(actual.people.find(row => row.id === admin.memberId)?.name).toMatch(/^#[a-f0-9]{10}$/);
    expect(JSON.stringify(actual)).not.toContain("@");
    expect(JSON.stringify(actual)).not.toContain(circle.id);
    expect(JSON.stringify(actual)).not.toContain(owner.memberId);
    expect(actual.actions[0]).toMatchObject({ assigneeId: null, circleId: null, canComplete: false });
    await expect(readWorldDirectory(owner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
    expect(await canOpenWorld(owner.actor, workspaceId)).toBe(false);
  });

  it("denies support-operated seats and isolates another workspace even for the same user", async () => {
    const { owner, partner, admin, workspaceId, command } = await fixture();
    const [{ workspaceId: other }] = await seedCommitmentOrganizations(["startup"]);
    await expect(readWorldDirectory(owner.actor, other)).rejects.toMatchObject({ status: 403 });
    await prisma.member.create({ data: { userId: owner.actor.user.id, workspaceId: other } });
    expect((await readWorldDirectory(owner.actor, other)).actions).toEqual([]);
    await expect(completeWorldAction(owner.actor, other, command)).rejects.toMatchObject({ status: 404 });
    await prisma.workspaceSupportGrant.create({
      data: { userId: owner.actor.user.id, workspaceId, role: "FULL", grantedByUserId: admin.actor.user.id },
    });
    expect((await readWorldDirectory(partner.actor, workspaceId)).people.map(row => row.id)).not.toContain(owner.memberId);
    await expect(readWorldDirectory(owner.actor, workspaceId)).rejects.toMatchObject({ status: 403 });
  });
});
