import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { retireContextGraphSourceDescendants } from "./context-graph-retirement";
import { SOURCE_PERMISSION_POLICY_VERSION } from "./source-permission-epochs";

const stats = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@corgtex/shared", async importOriginal => {
  const shared = await importOriginal<typeof import("@corgtex/shared")>();
  return { ...shared, prisma: shared.prisma.$extends({ query: {
    $allOperations({ args, query }) { stats.calls++; return query(args); },
  } }) };
});

it("retires only current descendants across a sparse graph with bounded query growth", async () => {
  const workspaceId = randomUUID();
  const sourceId = randomUUID();
  const otherId = randomUUID();
  const kind = "ContextGraphObject";
  const graph = Array.from({ length: 2721 }, () => ({
    id: randomUUID(), workspaceId, objectType: "Team", title: "Synthetic team",
  })).sort((a, b) => a.id.localeCompare(b.id));
  const lease = { lockedBy: "test", lockedAt: new Date() };
  await prisma.workspace.create({ data: { id: workspaceId, name: "Graph rehearsal", slug: workspaceId } });
  try {
    const parent = await prisma.workflowJob.create({ data: {
      workspaceId, status: "COMPLETED", type: "context-graph.reconcile", payload: { dateISO: "2026-12-21" },
    } });
    const job = await prisma.workflowJob.create({ data: {
      workspaceId, type: "context-graph.sync", dependsOnJobId: parent.id, status: "RUNNING", attempts: 1, ...lease,
      payload: { sourceType: "DOCUMENT", sourceId }, dedupeKey: workspaceId + ":context-graph-reconcile:DOCUMENT:" + sourceId + ":2026-12-21",
    } });
    await prisma.contextGraphObject.createMany({ data: graph });
    const original = (id: string) => ({ workspaceId, artifactType: "Document", artifactId: id, origin: "HUMAN_ORIGINAL",
      revision: 1, contentHash: "a".repeat(64), inputsJson: [], rootsJson: [] });
    const head = (index: number, documentId: string) => ({ ...original(graph[index].id),
      artifactType: kind, origin: "DERIVED", contentHash: "b".repeat(64), epochProofVersion: 1,
      permissionEpochsJson: { version: 1, policyVersion: SOURCE_PERMISSION_POLICY_VERSION,
        entries: [{ kind: "Document", id: documentId, epoch: "1" }] },
      rootsJson: [{ kind: "Document", id: documentId, fingerprint: "a".repeat(64) }] });
    const affected = [0, 249, 250, 499, 500, 2720];
    await prisma.artifactInputLineage.createMany({ data: [
      original(sourceId), original(otherId), ...affected.map(i => head(i, sourceId)),
      head(251, otherId), { ...head(252, sourceId), epochProofVersion: null },
      head(253, sourceId), { ...head(253, sourceId), revision: 2, origin: "UNKNOWN", rootsJson: [] },
    ] });
    const scope = { workspaceId, workflowJobId: job.id, sourceType: "DOCUMENT", sourceId, expectedLease: lease, attempts: 1 };
    stats.calls = 0;
    await retireContextGraphSourceDescendants(scope);
    const calls = stats.calls;
    const retired = await prisma.derivedArtifactRebuildState.findMany({ where: { workspaceId }, select: { targetId: true } });
    expect(retired.map(row => row.targetId).sort()).toEqual(affected.map(i => graph[i].id).sort());
    expect(await prisma.artifactInputLineage.count({ where: { workspaceId, origin: "UNKNOWN" } })).toBe(affected.length + 1);
    expect(await prisma.contextGraphObject.count({ where: { workspaceId, title: "Synthetic team" } })).toBe(graph.length);
    // Two set reads per page plus complete individual checks for the eight eligible heads.
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(200);

    // A publisher can commit a new head while retirement is waiting for
    // the graph row. Re-read after the lock, even for a previously empty head.
    let pending: Promise<void> | undefined;
    const blocked = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ContextGraphObject" WHERE id = ${graph[1].id} FOR UPDATE`;
      await tx.artifactInputLineage.create({ data: head(1, sourceId) });
      pending = retireContextGraphSourceDescendants(scope);
      for (let attempt = 0; attempt < 100; attempt++) {
        const [wait] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`;
        if (wait.blocked) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    }, { timeout: 10_000 });
    await pending;
    expect(blocked).toBe(true);
    expect(await prisma.derivedArtifactRebuildState.count({ where: { workspaceId, targetId: graph[1].id } })).toBe(1);
    expect(await prisma.derivedArtifactRebuildState.count({ where: { workspaceId } })).toBe(affected.length + 1);
  } finally {
    await prisma.workflowJob.deleteMany({ where: { workspaceId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
  }
});
