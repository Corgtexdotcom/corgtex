import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { readMemberDay } from "@/lib/member-day";
import { publishOwnWork } from "./own-work";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requirePageActor: auth }));
afterEach(() => {
  vi.unstubAllEnvs();
  auth.mockReset();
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
