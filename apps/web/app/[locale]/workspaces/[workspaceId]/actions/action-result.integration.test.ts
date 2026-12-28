import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { defaultStorage } from "@corgtex/storage";
import { submitPractice } from "@corgtex/domain";
import { seedCommitmentOrganizations } from "../../../../../../../packages/domain/src/testing/commitment-fixtures";
import { publishOwnWork } from "@/lib/own-work";
import { actionCompletionAction } from "./actions";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requirePageActor: auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  auth.mockReset();
});

it("rolls back evidence when a decision stops during the upload and links only the reviewed retry", async () => {
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("CORGTEX_PRACTICES", "1");
  vi.stubEnv("CORGTEX_WORLD", "0");
  const [{ workspaceId, owner, admin, partner }] = await seedCommitmentOrganizations(["startup"]);
  auth.mockResolvedValue(owner.actor);
  const caseId = randomUUID();
  const submit = (person: typeof owner, expectedVersion: number, step: Parameters<typeof submitPractice>[2]["step"]) =>
    submitPractice(person.actor, workspaceId, { caseId, requestId: randomUUID(), expectedVersion, step });
  await submit(admin, 0, { kind: "OPEN", method: "CONSENT", title: "Pickup gate", source: "Roster", terms: "Gate B",
    fallback: "Gate A", leadId: owner.memberId, eligibleIds: [partner.memberId], endsAt: new Date(Date.now() + 3600000).toISOString() });
  await submit(partner, 1, { kind: "RESPOND", choice: "YES", evidence: "Ready" });
  await submit(owner, 2, { kind: "DECIDE", evidence: "Agreed" });
  const task = await publishOwnWork({ workspaceId, memberId: owner.memberId, requestId: randomUUID(),
    practice: { caseId, version: 3 }, title: "Check gate", bodyMd: "Report access", dueAt: "" });
  if (task.status !== "saved") throw new Error("Missing Action");
  const { actionId } = task;
  const opened = await actionCompletionAction(workspaceId, actionId);
  if (opened.state !== "open") throw new Error("Missing review");
  const put = vi.spyOn(defaultStorage, "put").mockImplementation(async (key, bytes) => ({ key, size: bytes.length }));
  const remove = vi.spyOn(defaultStorage, "delete").mockResolvedValue(undefined);
  put.mockImplementationOnce(async (key, bytes) => {
    await submit(admin, 3, { kind: "STOP", evidence: "Gate B closed" });
    return { key, size: bytes.length };
  });
  const proof = new FormData();
  const fileName = "pickup-proof.txt";
  proof.set("stamp", opened.stamp);
  proof.set("completedVia", "Checked Gate B");
  proof.set("evidenceFile", new File(["Gate report"], fileName, { type: "text/plain" }));
  const records = async () => ({
    documents: await prisma.document.count({ where: { workspaceId, title: fileName } }),
    sources: await prisma.brainSource.count({ where: { workspaceId, fileName } }),
    links: await prisma.workItemEvidence.count({ where: { workspaceId, entityId: actionId } }),
  });
  const changed = await actionCompletionAction(workspaceId, actionId, proof);
  if (changed.state !== "open") throw new Error("Missing changed decision");
  expect(changed.practices).toEqual([{ caseId, title: "Pickup gate", revision: 1, phase: "STOPPED" }]);
  expect(changed.stamp).not.toBe(opened.stamp);
  expect(remove).toHaveBeenCalledWith(put.mock.calls[0][0]);
  expect(await records()).toEqual({ documents: 0, sources: 0, links: 0 });
  expect(await prisma.action.findUnique({ where: { id: actionId } })).toMatchObject({ status: "OPEN", completedVia: null });

  proof.set("stamp", changed.stamp);
  proof.set("completedVia", "Used the fallback at Gate A");
  expect(await actionCompletionAction(workspaceId, actionId, proof)).toEqual({ state: "saved" });
  expect(await records()).toEqual({ documents: 1, sources: 1, links: 1 });
  expect(await actionCompletionAction(workspaceId, actionId, proof)).toEqual({ state: "closed" });
  expect(put).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(1);
});
