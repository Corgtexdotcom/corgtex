import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { logger, prisma } from "@corgtex/shared";
import { RELEASE_DIAGNOSTIC_JOB_TYPE } from "@corgtex/domain";
import { truncateAllTables } from "../../shared/src/db-test-utils";
import { runPendingJobs } from "./outbox";

const sha = "a".repeat(40);
vi.mock("@corgtex/shared/release-metadata-node", async original => ({
  ...await original<typeof import("@corgtex/shared/release-metadata-node")>(),
  readReleaseBuildIdentity: () => ({ gitSha: "a".repeat(40) }),
}));

const workspaceIds: string[] = [];
beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || (!url.pathname.includes("test") && url.pathname !== "/corgtex_nightly")) {
    throw new Error("Queue integration tests require a local test database.");
  }
  await truncateAllTables();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.workflowJob.deleteMany({ where: { workspaceId: { in: workspaceIds } } });
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  workspaceIds.length = 0;
});

const past = new Date("2020-01-01T00:00:00Z");
const future = new Date("2099-01-01T00:00:00Z");

async function workspace(held = false) {
  const id = randomUUID();
  workspaceIds.push(id);
  return prisma.workspace.create({ data: {
    id, name: "Synthetic queue", slug: randomUUID(),
    ...(held ? { featureFlags: { create: { flag: "operator_import_inactive", enabled: true } } } : {}),
  } });
}

function graphJobs(workspaceId: string, length: number) {
  return Array.from({ length }, (_, index) => ({
    id: randomUUID(), workspaceId, type: "context-graph.sync", dedupeKey: randomUUID(),
    payload: {}, createdAt: new Date(past.getTime() + index), runAfter: past,
  }));
}

function diagnostic(workspaceId: string, order: number) {
  const id = randomUUID();
  return {
    id, workspaceId, type: RELEASE_DIAGNOSTIC_JOB_TYPE, dedupeKey: id,
    runAfter: past, createdAt: new Date(past.getTime() + order * 1000),
    payload: { schemaVersion: 1, jobId: id, workspaceId, nonce: randomUUID(),
      operationId: randomUUID(), expectedGitSha: sha, webGitSha: sha },
  };
}

it("starts one release check before a graph backlog while preserving ordinary capacity and eligibility", async () => {
  const active = await workspace(), held = await workspace(true);
  const graph = graphJobs(active.id, 479);
  await prisma.workflowJob.createMany({ data: graph });
  const excluded = [
    diagnostic(held.id, 1),
    { ...diagnostic(active.id, 2), runAfter: future },
    { ...diagnostic(active.id, 3), dependsOnJobId: graph[478].id },
    { ...diagnostic(active.id, 4), status: "RUNNING" as const, lockedBy: "other", lockedAt: new Date() },
  ];
  const first = diagnostic(active.id, 5), second = diagnostic(active.id, 6);
  await prisma.workflowJob.createMany({ data: [...excluded, second, first] });

  // A single execution slot makes completion order observable. Empty graph
  // payloads go through the real worker without triggering a graph rebuild.
  const processed = vi.spyOn(logger, "info").mockImplementation(() => {});
  expect(await runPendingJobs("queue-test", 25, 1)).toBe(25);
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
    status: "COMPLETED", attempts: 1, payload: { receipt: { workerGitSha: sha, nonce: first.payload.nonce } },
  });
  const order = processed.mock.calls
    .filter(([message]) => message === "workflow_job_processed")
    .map(([, fields]) => fields?.jobId);
  expect(order).toEqual([first.id, ...graph.slice(0, 24).map(row => row.id)]);
  expect(await prisma.workflowJob.count({ where: { type: "context-graph.sync", status: "COMPLETED" } })).toBe(24);
  expect(await prisma.workflowJob.count({
    where: { id: { in: [...excluded, second].map(row => row.id) }, attempts: 0 },
  })).toBe(5);
});

it("skips a row locked by another claimant and promotes the next available check", async () => {
  const active = await workspace();
  const older = graphJobs(active.id, 2);
  const locked = diagnostic(active.id, 1), available = diagnostic(active.id, 2);
  await prisma.workflowJob.createMany({ data: [...older, locked, available] });
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "WorkflowJob" WHERE id = ${locked.id} FOR UPDATE`;
    expect(await runPendingJobs("queue-test", 2, 1)).toBe(2);
  });
  const completed = await prisma.workflowJob.findMany({
    where: { status: "COMPLETED" }, select: { id: true }, orderBy: { createdAt: "asc" },
  });
  expect(completed.map(row => row.id)).toEqual([older[0].id, available.id]);
});

it("keeps one-slot turns FIFO", async () => {
  const active = await workspace();
  const old = await prisma.workflowJob.create({ data: {
    workspaceId: active.id, type: "synthetic.noop", dedupeKey: randomUUID(), payload: {}, createdAt: past, runAfter: past,
  } });
  const check = await prisma.workflowJob.create({ data: diagnostic(active.id, 1) });
  expect(await runPendingJobs("queue-test", 1, 1)).toBe(1);
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: "COMPLETED", attempts: 1 });
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: check.id } })).toEqual(check);
});

it("keeps SQL separate and gives it an exclusive turn once it is oldest", async () => {
  const active = await workspace();
  const [ordinary] = graphJobs(active.id, 1);
  await prisma.workflowJob.create({ data: ordinary });
  // An invalid synthetic source stops before opening any external connection.
  const sql = await prisma.workflowJob.create({ data: {
    workspaceId: active.id, type: "data-source.sync", dedupeKey: randomUUID(), payload: {},
    createdAt: new Date(past.getTime() + 1), runAfter: past,
  } });
  await prisma.workflowJob.create({ data: diagnostic(active.id, 1) });
  const check = await prisma.workflowJob.create({ data: diagnostic(active.id, 2) });
  expect(await runPendingJobs("queue-test", 2, 1)).toBe(2);
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: sql.id } })).toEqual(sql);
  expect(await runPendingJobs("queue-test", 25, 1)).toBe(1);
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: sql.id } })).toMatchObject({ attempts: 1 });
  expect(await prisma.workflowJob.findUniqueOrThrow({ where: { id: check.id } })).toEqual(check);
});
