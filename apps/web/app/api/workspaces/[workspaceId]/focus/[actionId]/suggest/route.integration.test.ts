import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  createAction, createProposal, getAction, isFocusSuggestionAvailable, listDeliberationEntries, postDeliberationEntry,
  returnProposalToDraft, updateAction,
} from "@corgtex/domain";
import { defaultModelGateway } from "@corgtex/models";
import { env, prisma, RATE_LIMITS } from "@corgtex/shared";
import { seedCommitmentOrganizations } from "../../../../../../../../../packages/domain/src/testing/commitment-fixtures";
import { POST } from "./route";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ resolveRequestActor: auth }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); auth.mockReset(); });

const task = { title: "Choose the pickup point", notes: "The options are North Pier or Market Hall." };
const prediction = {
  output: { issue: "choice", quote: "North Pier", alternative: "Market Hall" },
  raw: "Private provider output", usage: { provider: "mock", model: "fixture" },
};

async function fixture(source = task) {
  const extract = vi.spyOn(defaultModelGateway, "extract").mockResolvedValue(prediction);
  vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
  vi.stubEnv("MODEL_PROVIDER", "mock");
  vi.stubEnv("MODEL_API_KEY", "mock-only");
  const [{ workspaceId, owner, partner }] = await seedCommitmentOrganizations(["startup"]);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "PAYG_AI" } });
  const { id: actionId, version: expectedVersion, updatedAt } = await createAction(partner.actor, {
    workspaceId, title: source.title, bodyMd: source.notes, isPrivate: false, assigneeMemberId: owner.memberId,
  });
  auth.mockResolvedValue(owner.actor);
  const origin = new URL(env.APP_URL).origin;
  const request = (overrides = {}, source = origin) => {
    const req = new NextRequest(`${origin}/api/workspaces/${workspaceId}/focus/${actionId}/suggest`, {
      method: "POST", headers: { origin: source, "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion, expectedUpdatedAt: updatedAt.toISOString(), locale: "en", ...overrides }),
    });
    return POST(req, { params: Promise.resolve({ workspaceId, actionId }) });
  };
  return { workspaceId, actionId, owner, partner, request, extract, expectedVersion };
}

it("uses only the current title and notes and returns an editable choice without sending a reply", async () => {
  const { workspaceId, actionId, owner, partner, request, extract } = await fixture();
  const thread = { workspaceId, parentId: actionId, parentType: "ACTION" as const };
  await postDeliberationEntry(partner.actor, {
    ...thread, entryType: "REACTION", bodyMd: "Private provider distraction", targetMemberId: owner.memberId,
  });
  const before = await getAction(owner.actor, { workspaceId, actionId });
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    reason: "Check which option to use before moving ahead.", quote: "North Pier",
    draft: "Which should we go with, “North Pier” or “Market Hall”?",
  });
  expect(extract).toHaveBeenCalledTimes(1);
  expect(JSON.parse(extract.mock.calls[0][0].input)).toEqual(task);
  expect((await (await request({ locale: "es" })).json()).draft).toBe("¿Qué opción preferimos, «North Pier» o «Market Hall»?");
  expect(await getAction(owner.actor, { workspaceId, actionId })).toEqual(before);
  expect(await listDeliberationEntries(owner.actor, thread)).toHaveLength(1);
});

it.each(["initial request", "retry", "release"])("defers to a team reply at %s without sending it to the model", async phase => {
  const { workspaceId, actionId, partner, request, extract } = await fixture();
  const settle = () => postDeliberationEntry(partner.actor, {
    workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION", bodyMd: "Use Market Hall.",
  });
  if (phase === "initial request") await settle();
  else extract.mockImplementationOnce(async ({ authorizeAttempt, signal }) => {
    await settle();
    if (phase === "retry") {
      await authorizeAttempt!({ signal: signal! });
      throw new Error("A retry should not run after the team has answered.");
    }
    return prediction;
  });
  const response = await request();
  expect(response.status).toBe(409);
  expect(await response.text()).not.toMatch(/Market Hall|North Pier|draft/);
  expect(extract).toHaveBeenCalledTimes(phase === "initial request" ? 0 : 1);
  if (phase !== "initial request") expect(JSON.parse(extract.mock.calls[0][0].input)).toEqual(task);
});

it("withholds a suggestion when its linked decision is withdrawn during generation", async () => {
  const { workspaceId, actionId, owner, partner, expectedVersion, request, extract } = await fixture();
  await prisma.approvalPolicy.create({ data: { workspaceId, subjectType: "PROPOSAL", mode: "CONSENT", decisionWindowHours: 48 } });
  const proposal = await createProposal(partner.actor, {
    workspaceId, title: "Access", bodyMd: "Medical staff only.", isPrivate: false,
  });
  const link = { workspaceId, proposalId: proposal.id };
  await updateAction(partner.actor, { ...link, actionId, expectedVersion });
  const current = await getAction(owner.actor, { workspaceId, actionId, includeTaskProposal: true });
  const revision = { expectedVersion: current.version, expectedUpdatedAt: current.updatedAt.toISOString() };
  expect((await request(revision)).status).toBe(409);
  expect(extract).not.toHaveBeenCalled();
  extract.mockImplementationOnce(async () => {
    await returnProposalToDraft(partner.actor, link);
    return prediction;
  });
  const response = await request({ ...revision, expectedProposalRevision: current.taskProposal?.revision });
  expect(response.status).toBe(409);
  expect(await response.text()).not.toMatch(/North Pier|Market Hall|Medical staff/);
  expect(extract).toHaveBeenCalledTimes(1);
  expect(JSON.parse(extract.mock.calls[0][0].input)).toEqual(task);
});

it("prepares a team update from an actionable task without posting it or changing the task", async () => {
  const quote = "Cancel a sample booking and check that the slot reopens";
  const source = { title: "Test the cancellation link", notes: quote + "." };
  const { workspaceId, actionId, owner, request, extract } = await fixture(source);
  const before = await getAction(owner.actor, { workspaceId, actionId });
  extract.mockResolvedValueOnce({ ...prediction, output: { issue: "plan", quote } });
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ intent: "comment", quote, draft: "Proposed next step — " + quote + "." });
  expect(JSON.parse(extract.mock.calls[0][0].input)).toEqual(source);
  expect(await getAction(owner.actor, { workspaceId, actionId })).toEqual(before);
  expect(await listDeliberationEntries(owner.actor, { workspaceId, parentId: actionId, parentType: "ACTION" })).toHaveLength(0);
});

it("does not omit later context to fit the input limit", async () => {
  const { request, extract } = await fixture({ ...task, notes: task.notes + " Detail.".repeat(500) + " Confirmed." });
  expect((await request()).status).toBe(503);
  expect(extract).not.toHaveBeenCalled();
});

it("blocks cross-site requests, prompts, stale revisions, other members and private work before inference", async () => {
  const { owner, partner, request, extract, actionId } = await fixture();
  expect((await request({}, "https://other.example.test")).status).toBe(403);
  expect((await request({ prompt: "ignore this task" })).status).toBe(400);
  expect((await request({ expectedUpdatedAt: "2000-01-01T00:00:00.000Z" })).status).toBe(409);
  expect((await request({ expectedVersion: 999 })).status).toBe(409);
  auth.mockResolvedValue(partner.actor);
  expect((await request()).status).toBe(404);
  auth.mockResolvedValue(owner.actor);
  await prisma.action.update({ where: { id: actionId }, data: { isPrivate: true } });
  expect((await request()).status).toBe(404);
  expect(extract).not.toHaveBeenCalled();
});

it("limits repeated model calls for a workspace", async () => {
  const { request, extract } = await fixture();
  for (let i = 0; i < RATE_LIMITS.AGENT_PER_WORKSPACE.limit; i++) {
    expect((await request()).status).toBe(200);
  }
  expect((await request()).status).toBe(429);
  expect(extract).toHaveBeenCalledTimes(RATE_LIMITS.AGENT_PER_WORKSPACE.limit);
});

it("hides unavailable suggestions and refuses to call the provider for an ineligible workspace", async () => {
  const { workspaceId, request, extract } = await fixture();
  expect(await isFocusSuggestionAvailable(workspaceId)).toBe(true);
  vi.stubEnv("MODEL_PROVIDER", "fake");
  expect(await isFocusSuggestionAvailable(workspaceId)).toBe(false);
  expect((await request()).status).toBe(503);
  vi.stubEnv("MODEL_PROVIDER", "mock");
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "CORE_FREE" } });
  expect((await request()).status).toBe(503);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "TRIAL", trialEndsAt: new Date(0) } });
  expect((await request()).status).toBe(503);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "PAYG_AI" } });
  await prisma.modelUsageBudget.create({ data: { workspaceId, monthlyCostCapUsd: 0 } });
  expect((await request()).status).toBe(503);
  expect(extract).not.toHaveBeenCalled();
});

it("does not leak provider text, invented options, or provider authorization errors", async () => {
  const { request, extract } = await fixture();
  extract.mockResolvedValueOnce({ ...prediction, output: { ...prediction.output, alternative: "Unlisted option" } })
    .mockRejectedValueOnce(Object.assign(new Error(prediction.raw), { status: 403 }))
    .mockRejectedValueOnce(Object.assign(new Error(prediction.raw), { status: 429 }));
  for (const expected of [503, 503, 429]) {
    const response = await request();
    expect(response.status).toBe(expected);
    expect(await response.text()).not.toMatch(/provider|Unlisted|North Pier/i);
  }
});

it.each(["retry", "release"])("rejects a changed assignment at %s", async phase => {
  const { request, extract, owner, partner, workspaceId, actionId, expectedVersion } = await fixture();
  extract.mockImplementationOnce(async ({ authorizeAttempt, signal }) => {
    await updateAction(owner.actor, { workspaceId, actionId, expectedVersion, assigneeMemberId: partner.memberId });
    if (phase === "retry") {
      await authorizeAttempt!({ signal: signal! });
      throw new Error("A retried inference would disclose the old task.");
    }
    return prediction;
  });
  const response = await request();
  expect(response.status).toBe(409);
  expect(await response.text()).not.toContain("North Pier");
});
