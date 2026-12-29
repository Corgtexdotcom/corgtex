import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, type AppActor } from "@corgtex/shared";
import { seedWorldAgents } from "../../../scripts/world-agents";
import { createAgentIdentity, updateAgentIdentity } from "./agent-identity";
import { recordArtifactInputLineage } from "./source-lineage";
import { commandWorldAgent, readAgentQuestions, readWorldAgents, readWorldQuestion } from "./world-agents";

beforeEach(() => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  vi.stubEnv("AGENT_KILL_SWITCH", "false");
});
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const { id: workspaceId } = await prisma.workspace.create({ data: { name: "World agent test", slug: randomUUID(), plan: "PAYG_AI" } });
  async function member(role: "ADMIN" | "FACILITATOR" | "CONTRIBUTOR"): Promise<AppActor> {
    const user = await prisma.user.create({ data: { email: `${randomUUID()}@example.test`, displayName: "Team member", passwordHash: "synthetic" } });
    await prisma.member.create({ data: { workspaceId, userId: user.id, role } });
    return { kind: "user", user };
  }
  const actor = await member("ADMIN");
  const circle = await prisma.circle.create({ data: { workspaceId, name: "Production" } });
  await prisma.$transaction(tx => recordArtifactInputLineage({
    tx, actor, workspaceId, artifact: { kind: "Circle", id: circle.id }, content: circle, origin: "HUMAN_ORIGINAL", inputs: [],
  }));
  const { agentId, recorderId, runId, stepId, question } = await seedWorldAgents(actor, workspaceId, [circle.id]);
  const ask = { kind: "AGENT_ASK", agentId, text: "Draft a change to the delivery protocol." } as const;
  const reply = { kind: "AGENT_REPLY", agentId, runId, stepId, text: "Alert production immediately." } as const;
  const read = async (viewer = actor, ids = [circle.id]) => (await readWorldAgents(viewer, workspaceId, ids)).agents;
  return { workspaceId, actor, member, circle, ask, reply, agentId, recorderId, read, question };
}

async function eveningReview(actor: AppActor, workspaceId: string) {
  if (actor.kind !== "user") throw new Error("Expected a human reviewer");
  const agentKey = "proposal-drafting";
  const prompt = "Private evening request";
  const proposalDraft = { title: "Evening route", bodyMd: "Call the night shift." };
  const question = "Review the new route.";
  const detail = { prompt, proposalDraft };
  return prisma.$transaction(async tx => {
    const input = await tx.agentRequestInput.create({ data: { workspaceId, agentKey, userId: actor.user.id, prompt } });
    const run = await tx.agentRun.create({ data: {
      workspaceId, agentKey, triggerType: "MANUAL", goal: prompt, status: "WAITING_APPROVAL", approvalRequired: true,
      resultJson: { ...detail, approvalCheckpoint: { summary: question, detail } },
    } });
    const step = await tx.agentStep.create({ data: {
      agentRunId: run.id, name: "approval-checkpoint", status: "PENDING", inputJson: detail, outputJson: { question },
    } });
    for (const [kind, row] of [["AgentRun", run], ["AgentStep", step]] as const) {
      await recordArtifactInputLineage({
        tx, actor, workspaceId, artifact: { kind, id: row.id }, content: row, origin: "DERIVED",
        inputs: [{ kind: "AgentRequestInput", id: input.id }],
      });
    }
    return { run, step, prompt };
  });
}

describe("world agents and the native inbox", () => {
  it("shares the original review, queues a single advisory response and can request a new draft", async () => {
    const f = await fixture();
    const { actor, workspaceId, ask, reply } = f;
    const agents = await f.read();
    expect(agents.find(a => a.id === f.agentId)).toMatchObject({
      status: "WAITING_APPROVAL", stepId: reply.stepId, runId: reply.runId, question: f.question, canReply: true,
      canAsk: true, circleIds: [f.circle.id], review: expect.stringContaining("Late deliveries"),
    });
    expect(agents.find(a => a.id === f.recorderId)).toMatchObject({ canAsk: false, canReply: false, status: "AVAILABLE" });
    expect((await f.read(actor, [])).every(a => !a.circleIds.length)).toBe(true);
    expect(await prisma.workflowJob.count({ where: { workspaceId, type: "agent.proposal-drafting" } })).toBe(0);
    const { jobId } = await commandWorldAgent(actor, workspaceId, reply);
    const job = await prisma.workflowJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ workspaceId, type: "agent.proposal-drafting", payload: { feedbackInputId: expect.any(String) } });
    expect(JSON.stringify(job.payload)).not.toContain(reply.text);
    expect(await prisma.agentStep.findUniqueOrThrow({ where: { id: reply.stepId } })).toMatchObject({ status: "COMPLETED", humanFeedback: reply.text });
    expect((await f.read()).find(a => a.id === f.agentId)).toMatchObject({ question: null, canReply: false, canAsk: false, status: "PENDING" });
    await expect(commandWorldAgent(actor, workspaceId, ask)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await commandWorldAgent(await f.member("FACILITATOR"), workspaceId, ask);
    expect(await prisma.agentRequestInput.count({ where: { workspaceId, prompt: ask.text } })).toBe(1);
    expect(await prisma.workflowJob.count({ where: { workspaceId, type: "agent.proposal-drafting" } })).toBe(2);
    expect(await prisma.proposal.count({ where: { workspaceId } })).toBe(0);
  });

  it("keeps the private summary, exact review and queued receipt scoped to the same reviewer", async () => {
    const { actor, workspaceId, reply, member, question } = await fixture();
    if (actor.kind !== "user") throw new Error("Expected a human reviewer");
    const { id } = await prisma.member.findFirstOrThrow({ where: { workspaceId, userId: actor.user.id } });
    const other = await member("ADMIN");
    const today = () => readAgentQuestions(actor, workspaceId, id);
    const open = (viewer: AppActor = actor) => readWorldQuestion(viewer, workspaceId, reply.stepId);
    expect(await readAgentQuestions(actor, workspaceId, randomUUID())).toBeNull();
    const page = await today();
    expect(page?.items).toEqual([{ name: "Mira", title: "Late deliveries", stepId: reply.stepId,
      askedAt: expect.any(String), canReply: true }]);
    const pending = await open();
    expect(pending).toMatchObject({ item: { runId: reply.runId, stepId: reply.stepId, question }, sent: false });
    expect(await open(other)).toMatchObject({ item: null, sent: false });
    await expect(open(await member("CONTRIBUTOR"))).rejects.toMatchObject({ status: 403 });
    const { jobId } = await commandWorldAgent(actor, workspaceId, reply);
    const summary = { name: "Mira", title: "Late deliveries", stepId: reply.stepId, submittedAt: expect.any(String), status: "queued" };
    expect(await today()).toEqual({ items: [], more: false, revisions: [summary] });
    const queued = await open();
    expect(queued).toMatchObject({ item: null, sent: true, revision: { ...summary, feedback: reply.text } });
    expect(queued.revision?.original).toEqual({ question, review: pending.item?.review });
    expect(queued.revision?.revised).toBeUndefined();
    expect(JSON.stringify(queued)).not.toContain("Draft a protocol for late supplier deliveries.");
    for (const [status, expected] of [["RUNNING", "working"], ["PENDING", "retrying"], ["FAILED", "failed"],
      ["CANCELLED", "cancelled"], ["COMPLETED", "unavailable"]] as const) {
      await prisma.workflowJob.update({ where: { id: jobId }, data: { status, attempts: 1, error: "Private failure" } });
      const result = await open();
      expect(result.revision?.status).toBe(expected);
      expect(result.revision?.nextStepId).toBeUndefined();
      expect(result.revision?.revised).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain("Private failure");
    }
    const original = await prisma.workflowJob.findUniqueOrThrow({ where: { id: jobId } });
    await prisma.workflowJob.create({ data: { workspaceId, type: original.type, payload: {
      ...original.payload as object, runtimeMeta: { replayOfJobId: jobId },
    } } });
    expect((await open()).revision?.status).toBe("queued");
    expect(await open(other)).toMatchObject({ item: null, sent: false });
    vi.stubEnv("CORGTEX_WORLD", "workspace:elsewhere");
    await expect(open()).rejects.toMatchObject({ status: 404 });
  });

  it("links an author's receipt only to the visible checkpoint produced by its own job", async () => {
    const { actor, workspaceId, agentId, reply, read, member } = await fixture();
    const { jobId } = await commandWorldAgent(actor, workspaceId, reply);
    const { id: inputId } = await prisma.agentFeedbackInput.findFirstOrThrow({ where: { workspaceId, stepId: reply.stepId } });
    const detail = { prompt: "Change the route", proposalDraft: { title: "Late deliveries", bodyMd: "Check with dispatch." } };
    const question = "Review the updated route.";
    const step = await prisma.$transaction(async tx => {
      const run = await tx.agentRun.create({ data: {
        workspaceId, agentKey: "proposal-drafting", triggerType: "MANUAL", triggerRef: jobId, goal: detail.prompt,
        status: "WAITING_APPROVAL", approvalRequired: true, resultJson: { ...detail, approvalCheckpoint: { summary: question, detail } },
      } });
      const checkpoint = await tx.agentStep.create({ data: {
        agentRunId: run.id, name: "approval-checkpoint", status: "PENDING", inputJson: detail, outputJson: { question },
      } });
      for (const [kind, row] of [["AgentRun", run], ["AgentStep", checkpoint]] as const) {
        await recordArtifactInputLineage({ tx, actor, workspaceId, artifact: { kind, id: row.id }, content: row,
          origin: "DERIVED", inputs: [{ kind: "AgentFeedbackInput", id: inputId }] });
      }
      return checkpoint;
    });
    const view = async () => (await read()).find(a => a.id === agentId)!;
    expect((await view()).revisions?.[0].nextStepId).toBeUndefined();
    await prisma.workflowJob.update({ where: { id: jobId }, data: { status: "COMPLETED", completedAt: new Date() } });
    const ready = await view();
    expect(ready.stepId).toBe(step.id);
    expect(ready.revisions).toMatchObject([{ stepId: reply.stepId, status: "ready", nextStepId: step.id }]);
    expect(JSON.stringify(ready.revisions)).not.toContain(reply.text);
    expect(ready.revisions?.[0]).not.toHaveProperty("original");
    expect(ready.revisions?.[0]).not.toHaveProperty("revised");
    const receipt = () => readWorldQuestion(actor, workspaceId, reply.stepId);
    const comparison = (await receipt()).revision;
    expect(comparison?.original?.review).toContain("30 minutes late");
    expect(comparison?.revised).toEqual({ question, review: "Late deliveries\n\nCheck with dispatch." });
    expect(JSON.stringify(comparison)).not.toContain(detail.prompt);
    const peer = (await read(await member("ADMIN"))).find(a => a.id === agentId)!;
    expect(peer.revisions).toBeUndefined();
    expect(peer.stepId).not.toBe(step.id);
    await commandWorldAgent(actor, workspaceId, { ...reply, runId: step.agentRunId, stepId: step.id });
    const previous = (await view()).revisions?.find(r => r.stepId === reply.stepId);
    expect(previous?.status).toBe("closed");
    expect(previous?.nextStepId).toBeUndefined();
    const closed = (await receipt()).revision;
    expect(closed?.original).toEqual(comparison?.original);
    expect(closed?.revised).toBeUndefined();
  });

  it("keeps the six current receipts and opens older feedback only for the author", async () => {
    const { actor, workspaceId, reply, member, read } = await fixture();
    if (actor.kind !== "user") throw new Error("Expected a human reviewer");
    const { id } = await prisma.member.findFirstOrThrow({ where: { workspaceId, userId: actor.user.id } });
    const answer = async (command: typeof reply) => {
      const { jobId } = await commandWorldAgent(actor, workspaceId, command);
      await prisma.workflowJob.update({ where: { id: jobId }, data: { status: "COMPLETED", completedAt: new Date() } });
    };
    await answer(reply);
    for (let i = 0; i < 6; i++) {
      const { run, step } = await eveningReview(actor, workspaceId);
      await answer({ ...reply, runId: run.id, stepId: step.id });
    }
    const recent = await readAgentQuestions(actor, workspaceId, id);
    expect(recent?.revisions).toHaveLength(6);
    expect(recent?.moreRevisions).toBe(true);
    expect(JSON.stringify(recent)).not.toContain(reply.stepId);
    const page = await readAgentQuestions(actor, workspaceId, id, 2);
    expect(page?.revisions).toEqual(recent?.revisions);
    expect(page?.moreRevisions).toBeUndefined();
    expect(page?.earlier).toEqual([{ stepId: reply.stepId, name: "Mira", title: "Late deliveries",
      submittedAt: expect.any(String), status: "unavailable" }]);
    expect((await readWorldQuestion(actor, workspaceId, reply.stepId)).revision?.feedback).toBe(reply.text);
    expect((await readAgentQuestions(actor, workspaceId, id, 3))?.earlier).toEqual([]);
    expect((await read()).find(a => a.id === reply.agentId)?.moreRevisions).toBe(true);
    const other = await member("ADMIN");
    if (other.kind !== "user") throw new Error("Expected a human reviewer");
    const peer = await prisma.member.findFirstOrThrow({ where: { workspaceId, userId: other.user.id } });
    expect(await readAgentQuestions(other, workspaceId, peer.id, 2)).toBeNull();
  });

  it("keeps simultaneous reviews separate and admits a reply to an older live checkpoint", async () => {
    const { actor, workspaceId, agentId, reply, read } = await fixture();
    const { run, step, prompt } = await eveningReview(actor, workspaceId);
    const view = async () => (await read()).find(a => a.id === agentId)!;
    const both = await view();
    expect(both).toMatchObject({ runId: run.id, stepId: step.id, otherReviews: [
      { runId: reply.runId, stepId: reply.stepId, review: expect.stringContaining("Late deliveries") },
    ] });
    expect(JSON.stringify(both)).not.toContain(prompt);
    const earlier = () => readWorldQuestion(actor, workspaceId, reply.stepId);
    expect((await earlier()).item?.runId).toBe(reply.runId);
    await expect(commandWorldAgent(actor, workspaceId, { ...reply, stepId: step.id })).rejects.toMatchObject({ status: 403 });
    await commandWorldAgent(actor, workspaceId, reply);
    const pending = await view();
    expect((await earlier()).item).toBeNull();
    expect((await readWorldQuestion(actor, workspaceId, step.id)).item?.runId).toBe(run.id);
    expect(pending).toMatchObject({ runId: run.id, stepId: step.id, canReply: true, working: true });
    expect(pending.otherReviews).toBeUndefined();
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ status: 403 });
    expect(await prisma.agentStep.findUniqueOrThrow({ where: { id: step.id } })).toMatchObject({ status: "PENDING", humanFeedback: null });
    expect(await prisma.agentFeedbackInput.count({ where: { workspaceId } })).toBe(1);
  });

  it("withholds private approvals and rejects fabricated agent, workspace and step associations", async () => {
    const f = await fixture();
    const { actor, workspaceId, reply, ask } = f;
    const contributor = await f.member("CONTRIBUTOR");
    expect((await readWorldAgents(contributor, workspaceId, [])).canManageAgents).toBe(false);
    expect((await readWorldAgents(actor, workspaceId, [])).canManageAgents).toBe(true);
    for (const viewer of [contributor, await f.member("ADMIN")]) {
      expect((await f.read(viewer)).find(a => a.id === f.agentId)).toMatchObject({
        canReply: false, runId: null, stepId: null, question: null, review: null,
      });
      await expect(commandWorldAgent(viewer, workspaceId, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(commandWorldAgent(contributor, workspaceId, ask)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(commandWorldAgent(actor, randomUUID(), ask)).rejects.toThrow();
    await expect(f.read({ kind: "agent", authProvider: "bootstrap", workspaceIds: [workspaceId], label: "robot" })).rejects.toThrow();
    for (const command of [
      { ...ask, agentId: f.recorderId }, { ...reply, agentId: f.recorderId },
      { ...reply, stepId: randomUUID() }, { ...reply, runId: randomUUID() },
    ]) await expect(commandWorldAgent(actor, workspaceId, command)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await prisma.workspaceFeatureFlag.update({ where: { workspaceId_flag: { workspaceId, flag: "AGENT_GOVERNANCE" } }, data: { enabled: false } });
    expect(await f.read()).toEqual([]);
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await prisma.agentFeedbackInput.count({ where: { workspaceId } })).toBe(0);
  });

  it("leaves a review pending when spending, rate or identity policy disallows execution", async () => {
    const f = await fixture();
    const { workspaceId, actor, reply } = f;
    vi.stubEnv("AGENT_KILL_SWITCH", "true");
    expect((await readWorldQuestion(actor, workspaceId, reply.stepId)).item?.canReply).toBe(false);
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    vi.stubEnv("AGENT_KILL_SWITCH", "false");
    await prisma.modelUsageBudget.create({ data: { workspaceId, monthlyCostCapUsd: 0 } });
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await prisma.modelUsageBudget.delete({ where: { workspaceId } });
    await updateAgentIdentity(actor, { workspaceId, agentIdentityId: f.agentId, maxRunsPerHour: 1 });
    await expect(commandWorldAgent(actor, workspaceId, reply)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await updateAgentIdentity(actor, { workspaceId, agentIdentityId: f.agentId, isActive: false });
    expect((await f.read()).find(a => a.id === f.agentId)).toBeUndefined();
    expect(await prisma.agentStep.findUniqueOrThrow({ where: { id: reply.stepId } })).toMatchObject({ status: "PENDING", humanFeedback: null });
  });

  it("keeps external and unproven identities out of the execution path", async () => {
    const f = await fixture();
    const { actor, workspaceId } = f;
    const external = await createAgentIdentity(actor, { workspaceId, agentKey: "ext_private", displayName: "Partner", memberType: "EXTERNAL" });
    const legacy = await prisma.agentIdentity.create({ data: { workspaceId, agentKey: "legacy", displayName: "Unverified" } });
    // A newer run without any valid provenance cannot hide the admitted one.
    await prisma.agentRun.create({ data: {
      workspaceId, agentKey: "proposal-drafting", triggerType: "MANUAL", goal: "Unverified request",
      approvalRequired: true, status: "WAITING_APPROVAL", createdAt: new Date(Date.now() + 1000),
    } });
    const agents = await f.read();
    expect(agents.find(a => a.id === f.agentId)).toMatchObject({ runId: f.reply.runId, question: f.question });
    expect(agents.find(a => a.id === external.id)).toMatchObject({ external: true, key: "external", status: "DISCONNECTED", canAsk: false, canReply: false });
    expect(agents.find(a => a.id === legacy.id)).toBeUndefined();
    expect(JSON.stringify(agents)).not.toContain("ext_private");
    await expect(commandWorldAgent(actor, workspaceId, { ...f.ask, agentId: external.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
