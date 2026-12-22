"use server";

import { requirePageActor } from "@/lib/auth";
import { enforceDemoGuard } from "@/lib/demo-guard";
import { AppError, updateAgentConfig, updateAgentIdentity, submitAgentFeedback } from "@corgtex/domain";
import { revalidatePath } from "next/cache";
import { assertAgentModelOverrideAllowed } from "./model-override-options";


export async function toggleAgentAction(workspaceId: string, agentKey: string, enabled: boolean) {
  const actor = await requirePageActor();
  await updateAgentConfig(actor, { workspaceId, agentKey, enabled });
  revalidatePath(`/workspaces/${workspaceId}/agents`);
}

export async function updateAgentModelAction(workspaceId: string, agentKey: string, modelOverride: string | null) {
  const actor = await requirePageActor();
  assertAgentModelOverrideAllowed(modelOverride);
  await updateAgentConfig(actor, { workspaceId, agentKey, modelOverride });
  revalidatePath(`/workspaces/${workspaceId}/agents`);
}

export async function updateAgentSpendLimitAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = String(formData.get("workspaceId"));
  const agentIdentityId = String(formData.get("agentIdentityId"));
  
  const rawMaxSpend = String(formData.get("maxSpendPerRunCents"));
  const rawMaxRuns = String(formData.get("maxRunsPerDay"));
  
  const maxSpendPerRunCents = rawMaxSpend ? Math.round(parseFloat(rawMaxSpend) * 100) : null;
  const maxRunsPerDay = rawMaxRuns ? parseInt(rawMaxRuns, 10) : null;

  await updateAgentIdentity(actor, {
    workspaceId,
    agentIdentityId,
    maxSpendPerRunCents,
    maxRunsPerDay
  });

  revalidatePath(`/workspaces/${workspaceId}/agents`);
}

export async function updateAgentGovernancePolicyAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = String(formData.get("workspaceId"));
  const agentKey = String(formData.get("agentKey"));
  const governancePolicy = String(formData.get("governancePolicy") || "");

  await updateAgentConfig(actor, { workspaceId, agentKey, governancePolicy });
  revalidatePath(`/workspaces/${workspaceId}/agents`);
}

type ReplyOutcome = "sent" | "denied" | "changed";

export async function submitAgentFeedbackAction(_previous: ReplyOutcome | null, formData: FormData): Promise<ReplyOutcome> {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = String(formData.get("workspaceId"));
  const agentRunId = String(formData.get("agentRunId"));
  const stepId = String(formData.get("stepId"));
  const feedback = String(formData.get("feedback"));

  let outcome: ReplyOutcome = "sent";
  try {
    await submitAgentFeedback(actor, { workspaceId, agentRunId, stepId, feedback });
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.status === 403) return "denied";
    if (error.status !== 404 && error.status !== 409) throw error;
    outcome = "changed";
  }
  // Render the currently authorized questions, never retry an old step.
  revalidatePath(`/workspaces/${workspaceId}/agents`);
  return outcome;
}
