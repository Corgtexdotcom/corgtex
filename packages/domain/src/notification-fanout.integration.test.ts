import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { prisma, type AppActor } from "@corgtex/shared";
import { truncateAllTables } from "../../shared/src/db-test-utils";
import { createNotificationIntent, listNotifications } from "./notifications";
import {
  captureArtifactInputProof, captureArtifactPermissionEpochs, lineageContentFingerprint, recordArtifactInputLineage,
} from "./source-lineage";

const database = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
if (!["127.0.0.1", "localhost", "[::1]"].includes(database.hostname)
  || database.pathname !== "/corgtex_test" || database.searchParams.get("schema") !== "public") {
  throw new Error("Notification fanout tests require a disposable loopback corgtex_test database.");
}
beforeEach(truncateAllTables);

it("delivers a large review invitation in the normal transaction with independent recipient and shared source proofs", async () => {
  const { id: workspaceId } = await prisma.workspace.create({ data: { name: "Harvest Basket", slug: randomUUID() } });
  const users = await prisma.user.createManyAndReturn({ data: Array.from({ length: 134 }, (_, i) => ({
    email: `${randomUUID()}@example.test`, displayName: `Member ${i}`, passwordHash: "synthetic",
  })) });
  const [author, muted, inactive, system, ...recipients] = users;
  await prisma.user.updateMany({ where: { id: { in: [system.id, recipients[0].id] } }, data: { displayName: null } });
  await prisma.member.createMany({ data: users.map(user => ({
    workspaceId, userId: user.id, isActive: user.id !== inactive.id, kind: user.id === system.id ? "SYSTEM" : "HUMAN",
  } as const)) });
  const type = "proposal.opened";
  await prisma.notificationPreference.createMany({ data: [
    { userId: muted.id, notifType: "*", channel: "ALL" },
    { userId: muted.id, notifType: type, channel: "OFF" },
    { userId: recipients[0].id, notifType: type, channel: "ALL" },
  ] });
  const actor: AppActor = { kind: "user", user: author };
  const circle = await prisma.circle.create({ data: { workspaceId, name: "Routes" } });
  const proposal = await prisma.proposal.create({ data: {
    workspaceId, authorUserId: author.id, circleId: circle.id, title: "Winter pickup trial",
    bodyMd: "The Routes circle will review the change in two weeks.", status: "OPEN", publishedAt: new Date(),
  } });
  await prisma.$transaction(async tx => {
    const source = { kind: "Circle", id: circle.id } as const;
    await recordArtifactInputLineage({ tx, actor, workspaceId, artifact: source, content: circle,
      origin: "HUMAN_ORIGINAL", inputs: [] });
    await recordArtifactInputLineage({ tx, actor, workspaceId, artifact: { kind: "Proposal", id: proposal.id },
      content: proposal, origin: "DERIVED", inputs: [source] });
  });

  const producer: AppActor = { kind: "agent", authProvider: "bootstrap", label: "notification-event-producer", workspaceIds: [workspaceId] };
  const roots = await captureArtifactInputProof(producer, workspaceId, [{ kind: "Proposal", id: proposal.id, snapshot: proposal }]);
  expect(roots.map(root => root.kind)).toContain("Circle");
  const result = await prisma.$transaction(tx => createNotificationIntent(tx, {
    workspaceId, type, lineageActor: producer, lineageRoots: roots, actorUserId: author.id,
    recipientUserIds: [...users.map(user => user.id), recipients[0].id],
    entityType: "Proposal", entityId: proposal.id, title: `Review requested: ${proposal.title}`,
  }));
  expect(result.count).toBe(130);
  const rows = await prisma.notification.findMany({ where: { workspaceId } });
  expect(rows.map(row => row.userId).sort()).toEqual(recipients.map(user => user.id).sort());
  expect(await prisma.notificationDelivery.count({ where: { workspaceId } })).toBe(0);
  expect(await prisma.workflowJob.count({ where: { workspaceId } })).toBe(0);

  const manifests = await prisma.artifactInputLineage.findMany({ where: { workspaceId, artifactType: "Notification" } });
  expect(manifests.map(row => row.artifactId).sort()).toEqual(rows.map(row => row.id).sort());
  for (const row of [rows[0], rows[rows.length - 1]]) {
    const contentHash = lineageContentFingerprint("Notification", row);
    const proof = await prisma.$transaction(tx => captureArtifactPermissionEpochs(producer, workspaceId,
      [{ kind: "Notification", id: row.id, fingerprint: contentHash }, ...roots], tx));
    expect(manifests.find(item => item.artifactId === row.id)).toMatchObject({
      revision: 1, origin: "DERIVED", contentHash, rootsJson: roots, epochProofVersion: 1, permissionEpochsJson: proof,
    });
  }

  const [departing, staying] = recipients;
  const inbox = (user: typeof staying) => listNotifications({ kind: "user", user }, workspaceId);
  expect(await inbox(departing)).toHaveLength(1);
  await prisma.member.update({ where: { workspaceId_userId: { workspaceId, userId: departing.id } }, data: { isActive: false } });
  expect(await inbox(staying)).toMatchObject([{ userId: staying.id, entityId: proposal.id }]);
  await prisma.proposal.update({ where: { id: proposal.id }, data: { status: "DRAFT", publishedAt: null, isPrivate: true } });
  expect(await inbox(staying)).toEqual([]);
});
