import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { prisma } from "@corgtex/shared";
import { actionRequestSource, createAction } from "./actions";
import { seedCommitmentOrganizations } from "./testing/commitment-fixtures";

it("saves simultaneous independent drafts and published tasks alongside an idempotent request", async () => {
  const [{ workspaceId, people }] = await seedCommitmentOrganizations(["startup"]);
  const titles = ["Translate the brief", "Check the invoice", "Plan the visit", "Book the room"];
  const requester = people[4].actor;
  const keyed = {
    workspaceId, title: "Confirm receipt",
    source: actionRequestSource("API_REQUEST", requester.user.id, randomUUID()),
  };
  const saved = await Promise.all([
    ...titles.map((title, index) => createAction(people[index].actor, {
      workspaceId, title, isPrivate: index < 2, assigneeMemberId: people[index].memberId,
    })),
    createAction(requester, keyed),
    createAction(requester, keyed),
  ]);
  expect(saved[4].id).toBe(saved[5].id);
  expect(new Set(saved.map(action => action.id)).size).toBe(5);
  expect(await prisma.action.count({ where: { workspaceId } })).toBe(5);
  for (const [index, title] of titles.entries()) {
    expect(saved[index]).toMatchObject({
      title, assigneeMemberId: people[index].memberId, status: index < 2 ? "DRAFT" : "OPEN",
    });
  }
});
