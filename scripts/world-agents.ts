import { prisma, type AppActor } from "@corgtex/shared";
import { assignAgentToCircle, createAgentIdentity } from "../packages/domain/src/agent-identity";
import { recordArtifactInputLineage } from "../packages/domain/src/source-lineage";

/** Synthetic local rehearsal data. No credentials, worker jobs or model calls. */
export async function seedWorldAgents(actor: AppActor, workspaceId: string, circleIds: string[]) {
  const db = new URL(process.env.DATABASE_URL ?? "http://missing");
  if (process.env.NODE_ENV !== "test" || actor.kind !== "user" || !circleIds.length ||
      !["postgresql:", "postgres:"].includes(db.protocol) || db.searchParams.has("host") ||
      !["localhost", "127.0.0.1", "[::1]"].includes(db.hostname) ||
      !["/corgtex_test", "/corgtex_world_test"].includes(db.pathname)) {
    throw new Error("Use an isolated local world test database, a member and at least one circle.");
  }

  const agentKey = "proposal-drafting";
  const writer = await createAgentIdentity(actor, {
    workspaceId, agentKey, displayName: "Mira",
    purposeMd: "Draft governance proposals for review by the circle.",
  });
  await prisma.workspaceFeatureFlag.upsert({
    where: { workspaceId_flag: { workspaceId, flag: "AGENT_GOVERNANCE" } },
    create: { workspaceId, flag: "AGENT_GOVERNANCE", enabled: true },
    update: { enabled: true },
  });
  const recorder = await createAgentIdentity(actor, {
    workspaceId, agentKey: "meeting-summary", displayName: "Nico",
    purposeMd: "Turn meeting transcripts into summaries.",
  });
  await assignAgentToCircle(actor, { workspaceId, agentIdentityId: writer.id, circleId: circleIds[0] });
  await assignAgentToCircle(actor, { workspaceId, agentIdentityId: recorder.id, circleId: circleIds[1] ?? circleIds[0] });

  return prisma.$transaction(async tx => {
    const prompt = "Draft a protocol for late supplier deliveries.";
    const request = await tx.agentRequestInput.create({
      data: { workspaceId, agentKey, userId: actor.user.id, prompt },
    });
    const proposalDraft = {
      title: "Late deliveries",
      bodyMd: "If a delivery is over 30 minutes late, receiving contacts the supplier. If the next shift is at risk, alert the production lead.",
    };
    const question = "Should receiving alert production after 30 minutes, or only when a shift is at risk?";
    const detail = { proposalDraft, prompt };
    const run = await tx.agentRun.create({
      data: {
        workspaceId, agentKey, triggerType: "MANUAL", goal: prompt, status: "WAITING_APPROVAL",
        approvalRequired: true, resultJson: { ...detail, approvalCheckpoint: { summary: question, detail } },
      },
    });
    const step = await tx.agentStep.create({
      data: {
        agentRunId: run.id, name: "approval-checkpoint", status: "PENDING",
        inputJson: detail, outputJson: { question },
      },
    });
    for (const [kind, row] of [["AgentRun", run], ["AgentStep", step]] as const) {
      await recordArtifactInputLineage({
        tx, actor, workspaceId, artifact: { kind, id: row.id }, content: row,
        origin: "DERIVED", inputs: [{ kind: "AgentRequestInput", id: request.id }],
      });
    }
    return { agentId: writer.id, recorderId: recorder.id, runId: run.id, stepId: step.id, question };
  });
}
