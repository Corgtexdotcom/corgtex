import { describe, expect, it } from "vitest";
import { worldAgentCommand, worldAgentReview } from "./world-agents";

const question = "Add a review date?";
const step = {
  id: "s", agentRunId: "r", status: "PENDING", name: "approval-checkpoint", humanFeedback: null,
  outputJson: { question },
} as const;
const proposalDraft = { title: "Shift handoffs", bodyMd: "Record the handover." };
const run = {
  id: "r", status: "WAITING_APPROVAL", approvalRequired: true, agentKey: "proposal-drafting",
  resultJson: { prompt: "private prompt", proposalDraft, approvalCheckpoint: { summary: question, detail: { proposalDraft } } },
} as const;

describe("workspace agent questions", () => {
  it("exposes the reviewed draft without hidden prompt context", () => {
    expect(worldAgentReview(run, step)).toEqual({
      question, review: "Shift handoffs\n\nRecord the handover.", stepId: "s", proposalId: null,
    });
  });

  it("rejects stale, unrelated, answered and malformed questions", () => {
    expect(worldAgentReview({ ...run, status: "COMPLETED" }, step)).toBeNull();
    expect(worldAgentReview({ ...run, approvalRequired: false }, step)).toBeNull();
    expect(worldAgentReview({ ...run, agentKey: "meeting-summary" }, step)).toBeNull();
    expect(worldAgentReview({ ...run, resultJson: {} }, step)).toBeNull();
    expect(worldAgentReview({ ...run, resultJson: { ...run.resultJson, proposalDraft: { ...proposalDraft, title: "Changed" } } }, step)).toBeNull();
    expect(worldAgentReview(run, { ...step, outputJson: { question: "Changed" } })).toBeNull();
    expect(worldAgentReview(run, { ...step, agentRunId: "other" })).toBeNull();
    expect(worldAgentReview(run, { ...step, status: "COMPLETED" })).toBeNull();
    expect(worldAgentReview(run, { ...step, humanFeedback: "Already answered" })).toBeNull();
  });

  it("requires the same constitution proposal and impact in both records", () => {
    const detail = { proposalId: "p", impactSummary: "Requires a vote." };
    const resultJson = { ...detail, approvalCheckpoint: { summary: question, detail } };
    const assessment = { ...run, agentKey: "constitution-update-trigger", resultJson };
    expect(worldAgentReview(assessment, step)).toEqual({ question, review: detail.impactSummary, proposalId: "p", stepId: "s" });
    expect(worldAgentReview({ ...assessment, resultJson: { ...resultJson, proposalId: "other" } }, step)).toBeNull();
  });

  it("only accepts authored prompts or feedback bound to a run and step", () => {
    const ask = { kind: "AGENT_ASK", agentId: "a", text: "  Revise.  " };
    expect(worldAgentCommand.parse(ask).text).toBe("Revise.");
    const reply = { ...ask, kind: "AGENT_REPLY", runId: "r", stepId: "s" };
    for (const invalid of [
      { ...ask, kind: "AGENT_REPLY" }, { ...ask, text: "" }, { ...ask, text: "x".repeat(8001) },
      { ...ask, workspaceId: "other" }, { ...reply, agentKey: "inbox-triage" },
      { ...reply, text: "a\0b" }, { ...reply, text: "a".repeat(4001) }, { ...reply, approval: true },
    ]) expect(worldAgentCommand.safeParse(invalid).success).toBe(false);
  });
});
