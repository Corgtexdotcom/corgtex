import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAdviceRequest, createSession, recordArtifactInputLineage } from "@corgtex/domain";
import { prisma, sessionCookieName, type AppActor } from "@corgtex/shared";
import { PUT } from "./route";
import { truncateAllTables } from "../../../../../../../packages/shared/src/db-test-utils";
import { createNotificationsForEvent, runPendingJobs } from "@corgtex/workflows";

const { mail } = vi.hoisted(() => ({ mail: vi.fn() }));
vi.mock("@corgtex/shared", async original => ({
  ...await original<typeof import("@corgtex/shared")>(),
  sendEmail: mail,
}));

const type = "advice.reminder_due";
beforeEach(async () => {
  const db = new URL(process.env.DATABASE_URL ?? "");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(db.hostname) || db.pathname !== "/corgtex_test"
    || db.searchParams.has("host") || (db.searchParams.get("schema") ?? "public") !== "public") {
    throw new Error("Reminder replay requires a disposable, local corgtex_test database.");
  }
  await truncateAllTables();
  mail.mockReset().mockRejectedValue(new Error("Unexpected provider call"));
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => { vi.useRealTimers(); });

async function fixture(audienceType: "MEMBERS" | "CIRCLE" = "MEMBERS") {
  const { id: workspaceId } = await prisma.workspace.create({ data: { name: "Synthetic planning group", slug: randomUUID() } });
  const [owner, recipient] = await Promise.all(["Lee", "Alex"].map(displayName => prisma.user.create({
    data: { email: `${randomUUID()}@example.test`, displayName, passwordHash: "synthetic" },
  })));
  const [, member] = await Promise.all([owner, recipient].map(user => prisma.member.create({
    data: { workspaceId, userId: user.id, role: "CONTRIBUTOR" },
  })));
  const { token } = await createSession(recipient.id);
  async function preference(channel: "EMAIL" | "OFF" | "USE_DEFAULT") {
    const req = new NextRequest("http://localhost/api/user/notifications/preferences", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ notifType: type, channel }),
    });
    req.cookies.set(sessionCookieName(), token);
    expect((await PUT(req)).status).toBe(200);
  }
  await preference("EMAIL");

  const actor: AppActor = { kind: "user", user: owner };
  const subject = await prisma.action.create({ data: {
    workspaceId, authorUserId: owner.id, title: "Confirm the rota", status: "OPEN", isPrivate: false,
  } });
  await prisma.$transaction(tx => recordArtifactInputLineage({
    tx, actor, workspaceId, artifact: { kind: "Action", id: subject.id },
    content: subject, origin: "HUMAN_ORIGINAL", inputs: [],
  }));
  const reminderAt = new Date(Date.now() + 60_000);
  const deadlineAt = new Date(Date.now() + 3_600_000);
  const roleExpiresAt = new Date(Date.now() + 120_000);
  let targetCircleId: string | undefined;
  if (audienceType === "CIRCLE") {
    const circle = await prisma.circle.create({ data: { workspaceId, name: "Scheduling" } });
    targetCircleId = circle.id;
    await prisma.$transaction(tx => recordArtifactInputLineage({
      tx, actor, workspaceId, artifact: { kind: "Circle", id: circle.id },
      content: circle, origin: "HUMAN_ORIGINAL", inputs: [],
    }));
    const role = await prisma.role.create({ data: {
      circleId: circle.id, name: "Shift coordination", accountabilities: [], artifacts: [],
    } });
    await prisma.roleAssignment.create({ data: { roleId: role.id, memberId: member.id, expiresAt: roleExpiresAt } });
  }
  const request = await createAdviceRequest(actor, {
    workspaceId, subjectType: "ACTION", subjectId: subject.id, audienceType, targetCircleId,
    memberIds: audienceType === "MEMBERS" ? [member.id] : [],
    messageMd: "Are these shifts covered?", idempotencyId: randomUUID(), reminderAt, deadlineAt,
  });
  vi.setSystemTime(reminderAt);
  const job = await prisma.workflowJob.findFirstOrThrow({ where: { workspaceId, type: "advice.request.reminder" } });
  await runDueJob(job.id);
  async function publish() {
    const events = await prisma.event.findMany({ where: { type, workspaceId } });
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      await prisma.$transaction(tx => createNotificationsForEvent(tx, event), { timeout: 30_000 });
    }
  }
  async function reply() {
    await prisma.deliberationEntry.create({ data: {
      workspaceId, authorUserId: recipient.id, parentType: "ACTION", parentId: subject.id,
      adviceRequestId: request.id, entryType: "REACTION", bodyMd: "Covered.",
    } });
  }
  async function queued() {
    await publish();
    const deliveries = await prisma.notificationDelivery.findMany({ where: { workspaceId, userId: recipient.id } });
    expect(deliveries).toMatchObject([{ channel: "EMAIL", status: "PENDING" }]);
    const id = deliveries[0].id;
    const deliveryJob = await prisma.workflowJob.findUniqueOrThrow({ where: { dedupeKey: `notification-delivery:${id}` } });
    return { id, jobId: deliveryJob.id };
  }
  return { member, deadlineAt, roleExpiresAt, queued, publish, preference, reply, job, workspaceId };
}

// PostgreSQL uses its own clock for claims. Advance only the named synthetic
// job and run the real claim, retry and completion code one job at a time.
async function runDueJob(id: string) {
  await prisma.workflowJob.update({ where: { id }, data: { runAfter: new Date(0) } });
  expect(await runPendingJobs("synthetic-reminder-worker", 1, 1)).toBe(1);
  return prisma.workflowJob.findUniqueOrThrow({ where: { id } });
}

it("sends once after a reclaimed reminder job and a lost provider acknowledgement", async () => {
  const { job, queued, workspaceId } = await fixture();
  // The first process committed the event and died before acknowledging the job.
  await prisma.workflowJob.update({ where: { id: job.id }, data: {
    status: "RUNNING", lockedBy: "interrupted-worker", lockedAt: new Date(0),
  } });
  expect(await runPendingJobs("replacement-worker", 1, 1)).toBe(1);
  expect(await prisma.event.count({ where: { workspaceId, type } })).toBe(2);
  const { id, jobId } = await queued();
  expect(await prisma.notification.count({ where: { workspaceId, type } })).toBe(1);

  const accepted = new Set<string>();
  mail.mockImplementation(async ({ idempotencyKey }, controls) => {
    await controls.authorizeAttempt({ signal: controls.signal });
    if (!accepted.has(idempotencyKey)) {
      accepted.add(idempotencyKey);
      throw new Error("Synthetic lost acknowledgement");
    }
    return { status: "SENT", providerMessageId: "receipt" };
  });
  expect(await runDueJob(jobId)).toMatchObject({ status: "PENDING", attempts: 1 });
  expect(await runDueJob(jobId)).toMatchObject({ status: "COMPLETED", attempts: 2 });
  expect(mail).toHaveBeenCalledTimes(2);
  expect([...accepted]).toEqual([`notification-delivery:${id}`]);
  expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } }))
    .toMatchObject({ status: "SENT", attempts: 2, providerMessageId: "receipt" });
});

it.each(["OFF", "USE_DEFAULT", "membership revoked", "membership restored", "answered", "expired"] as const)(
  "withholds an already queued reminder after %s", async change => {
    const { member, deadlineAt, queued, preference, reply } = await fixture();
    const { id, jobId } = await queued();
    if (change === "membership revoked" || change === "membership restored") {
      await prisma.member.update({ where: { id: member.id }, data: { isActive: false } });
      if (change === "membership restored") {
        await prisma.member.update({ where: { id: member.id }, data: { isActive: true } });
      }
    } else if (change === "answered") await reply();
    else if (change === "expired") vi.setSystemTime(deadlineAt.getTime() + 1);
    else await preference(change);
    expect(await runDueJob(jobId)).toMatchObject({ status: "COMPLETED" });
    expect(mail).not.toHaveBeenCalled();
    expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "SKIPPED" });
  },
);

it("checks a mute made through the API while the provider is preparing to send", async () => {
  const { queued, preference } = await fixture();
  const { id, jobId } = await queued();
  let sent = false;
  mail.mockImplementation(async (_email, controls) => {
    await preference("OFF");
    await controls.authorizeAttempt({ signal: controls.signal });
    sent = true;
    return { status: "SENT", providerMessageId: "unexpected" };
  });
  expect(await runDueJob(jobId)).toMatchObject({ status: "COMPLETED" });
  expect(mail).toHaveBeenCalledOnce();
  expect(sent).toBe(false);
  expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "SKIPPED" });
});

it("cannot claim a delivery from a different workspace", async () => {
  const { queued } = await fixture();
  const { id, jobId } = await queued();
  const foreign = await prisma.workspace.create({ data: { name: "Synthetic other group", slug: randomUUID() } });
  await prisma.workflowJob.update({ where: { id: jobId }, data: { workspaceId: foreign.id } });
  expect(await runDueJob(jobId)).toMatchObject({ status: "COMPLETED" });
  expect(mail).not.toHaveBeenCalled();
  expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "PENDING" });
});

it("excludes an expired circle role before creating the notification", async () => {
  const { roleExpiresAt, publish, workspaceId } = await fixture("CIRCLE");
  vi.setSystemTime(roleExpiresAt);
  await publish();
  expect(await prisma.notification.count({ where: { workspaceId, type } })).toBe(0);
});

it("withholds a queued circle reminder when the role expires while the user remains a member", async () => {
  const { roleExpiresAt, queued } = await fixture("CIRCLE");
  const { id, jobId } = await queued();
  vi.setSystemTime(roleExpiresAt);
  expect(await runDueJob(jobId)).toMatchObject({ status: "COMPLETED" });
  expect(mail).not.toHaveBeenCalled();
  expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "SKIPPED" });
});

it.each(["answered", "OFF"] as const)("does not create a reminder in the inbox after %s", async change => {
  const { reply, preference, publish, workspaceId } = await fixture();
  if (change === "answered") await reply();
  else await preference("OFF");
  await publish();
  expect(await prisma.notification.count({ where: { workspaceId, type } })).toBe(0);
  expect(await prisma.notificationDelivery.count({ where: { workspaceId } })).toBe(0);
  expect(mail).not.toHaveBeenCalled();
});
