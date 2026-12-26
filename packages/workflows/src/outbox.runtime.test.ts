import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpScopesHash } from "../../shared/src/mcp-context";
import { getNextPollIntervalMs, getWorkerPollOutcome } from "../../../apps/worker/src/polling";

const {
  oauthSyncMock,
  prismaMock,
  txMock,
  loggerMock,
  runAgentWorkflowJobMock,
  runDailyDigestMock,
  runSlackAgentMock,
  runSlackContextSummaryMock,
  runSlackProactiveScanMock,
  sendDemoWelcomeNewspaperMock,
  processSlackInboundEventMock,
  captureReferencesForSourceMock,
  purgeExpiredCommunicationMessagesMock,
  syncSlackPublicArchiveForWorkspaceMock,
  runMeetingAgendaThreadEditMock,
  runMeetingAgendaPreparationMock,
  ensureMeetingSeriesOccurrencesMock,
  runControlPlaneClientMigrationWorkerVerificationJobMock,
  runControlPlaneFleetSnapshotJobMock,
  runControlPlaneReleaseDeployJobMock,
  runEnterpriseAppHealthCheckJobMock,
  syncRecorderCalendarSourceMock,
  runMeetingAudioAssetTranscriptionMock,
  getWorkspaceDigestSettingsMock,
  getNewspaperLocalDatePartsMock,
  getNewspaperDueOccurrenceMock,
  isNewspaperScheduleDueMock,
  recordMeetingTranscriptProcessingStageMock,
  markMeetingTranscriptProcessingReadyMock,
  createNotificationIntentMock,
  deliverNotificationDeliveryMock,
  sendCrmInquiryAcknowledgementMock,
  runFinanceReportImportExtractionJobMock,
  runFinanceReportImportProposalJobMock,
} = vi.hoisted(() => ({
  oauthSyncMock: vi.fn(),
  prismaMock: {
    mcpOAuthAccessToken: { findUnique: vi.fn() },
    workspaceSupportGrant: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    workflowJob: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      createMany: vi.fn(),
    },
    meetingSeries: {
      findMany: vi.fn(),
    },
    workspace: {
      findMany: vi.fn(),
    },
    member: {
      findMany: vi.fn(),
    },
    externalDataSource: {
      findMany: vi.fn(),
    },
    communicationInstallation: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    customerDeployment: {
      findMany: vi.fn(),
    },
    appRuntime: {
      findMany: vi.fn(),
    },
  },
  txMock: {
    $queryRaw: vi.fn(),
    event: { update: vi.fn() },
    mcpOAuthAccessToken: { findUnique: vi.fn() },
    workflowJob: {
      updateMany: vi.fn(),
      upsert: vi.fn(),
      createMany: vi.fn(),
    },
  },
  loggerMock: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  runAgentWorkflowJobMock: vi.fn(),
  runDailyDigestMock: vi.fn(),
  runSlackAgentMock: vi.fn(),
  runSlackContextSummaryMock: vi.fn(),
  runSlackProactiveScanMock: vi.fn(),
  sendDemoWelcomeNewspaperMock: vi.fn(),
  processSlackInboundEventMock: vi.fn(),
  captureReferencesForSourceMock: vi.fn(),
  purgeExpiredCommunicationMessagesMock: vi.fn(),
  syncSlackPublicArchiveForWorkspaceMock: vi.fn(),
  runMeetingAgendaThreadEditMock: vi.fn(),
  runMeetingAgendaPreparationMock: vi.fn(),
  ensureMeetingSeriesOccurrencesMock: vi.fn(),
  runControlPlaneClientMigrationWorkerVerificationJobMock: vi.fn(),
  runControlPlaneFleetSnapshotJobMock: vi.fn(),
  runControlPlaneReleaseDeployJobMock: vi.fn(),
  runEnterpriseAppHealthCheckJobMock: vi.fn(),
  syncRecorderCalendarSourceMock: vi.fn(),
  runMeetingAudioAssetTranscriptionMock: vi.fn(),
  getWorkspaceDigestSettingsMock: vi.fn(),
  getNewspaperLocalDatePartsMock: vi.fn(),
  getNewspaperDueOccurrenceMock: vi.fn(),
  isNewspaperScheduleDueMock: vi.fn(),
  recordMeetingTranscriptProcessingStageMock: vi.fn(),
  markMeetingTranscriptProcessingReadyMock: vi.fn(),
  createNotificationIntentMock: vi.fn(),
  deliverNotificationDeliveryMock: vi.fn(),
  sendCrmInquiryAcknowledgementMock: vi.fn(),
  runFinanceReportImportExtractionJobMock: vi.fn(),
  runFinanceReportImportProposalJobMock: vi.fn(),
}));

vi.mock("@corgtex/shared", async () => ({
  ...(await import("../../shared/src/support-context")),
  ...(await import("../../shared/src/mcp-context")),
  logger: loggerMock,
  prisma: prismaMock,
  toInputJson: (value: unknown) => value,
}));

vi.mock("./handlers/knowledge-sync", async importOriginal => ({
  ...await importOriginal<typeof import("./handlers/knowledge-sync")>(),
  handleOAuthDocumentsSync: oauthSyncMock,
  handleOAuthEmailSync: oauthSyncMock,
  handleEventKnowledgeSync: oauthSyncMock,
}));

vi.mock("./handlers/agent-dispatch", () => ({
  runAgentWorkflowJob: runAgentWorkflowJobMock,
}));

vi.mock("./handlers/finance-report-import", () => ({
  FINANCE_REPORT_IMPORT_EXTRACTION_JOB_TYPE: "finance-report-import.extract",
  FINANCE_REPORT_IMPORT_PROPOSAL_JOB_TYPE: "finance-report-import.interpret",
  runFinanceReportImportExtractionJob: runFinanceReportImportExtractionJobMock,
  runFinanceReportImportProposalJob: runFinanceReportImportProposalJobMock,
}));

vi.mock("@corgtex/agents", () => ({
  runDailyDigest: runDailyDigestMock,
  runAgentWorkflowJob: runAgentWorkflowJobMock,
  runSlackAgent: runSlackAgentMock,
  runSlackContextSummary: runSlackContextSummaryMock,
  runSlackProactiveScan: runSlackProactiveScanMock,
  sendDemoWelcomeNewspaper: sendDemoWelcomeNewspaperMock,
}));

vi.mock("@corgtex/knowledge", () => ({
  syncKnowledgeForSource: vi.fn(),
}));

vi.mock("@corgtex/domain", async () => ({
  ...await import("../../domain/src/native-meeting-workflow-principal"),
  ...await import("../../domain/src/source-lineage-rebuild"),
  withWorkspaceSupportExecution: (await import("../../domain/src/workspace-support-access")).withWorkspaceSupportExecution,
  withMcpConnectionExecution: (await import("../../domain/src/mcp-execution")).withMcpConnectionExecution,
  recordGovernanceScore: vi.fn(),
  createWebhookDeliveries: vi.fn(),
  deliverWebhook: vi.fn(),
  syncBrainArticleKnowledge: vi.fn(),
  fetchCalendarEvents: vi.fn(),
  processSlackInboundEvent: processSlackInboundEventMock,
  captureReferencesForSource: captureReferencesForSourceMock,
  purgeExpiredCommunicationMessages: purgeExpiredCommunicationMessagesMock,
  syncSlackPublicArchiveForWorkspace: syncSlackPublicArchiveForWorkspaceMock,
  slackPublicArchiveEnabled: (settings: {publicArchiveSyncEnabled?:boolean} | null) => settings?.publicArchiveSyncEnabled !== false,
  runMeetingAgendaThreadEdit: runMeetingAgendaThreadEditMock,
  postMeetingSummaryToAgendaThread: vi.fn(async () => ({ posted: true })),
  runMeetingAgendaPreparation: runMeetingAgendaPreparationMock,
  ensureMeetingSeriesOccurrences: ensureMeetingSeriesOccurrencesMock,
  CONTROL_PLANE_CLIENT_MIGRATION_VERIFY_JOB_TYPE: "control-plane.client-migration.verify",
  runControlPlaneClientMigrationWorkerVerificationJob: runControlPlaneClientMigrationWorkerVerificationJobMock,
  CONTROL_PLANE_FLEET_SNAPSHOT_JOB_TYPE: "control-plane.fleet-snapshot",
  runControlPlaneFleetSnapshotJob: runControlPlaneFleetSnapshotJobMock,
  CONTROL_PLANE_RELEASE_DEPLOY_JOB_TYPE: "control-plane.release.deploy-latest",
  RELEASE_DIAGNOSTIC_JOB_TYPE: "runtime.release-diagnostic.v1",
  runControlPlaneReleaseDeployJob: runControlPlaneReleaseDeployJobMock,
  ENTERPRISE_APP_HEALTH_CHECK_JOB_TYPE: "enterprise-app.health.check",
  runEnterpriseAppHealthCheckJob: runEnterpriseAppHealthCheckJobMock,
  syncRecorderCalendarSource: syncRecorderCalendarSourceMock,
  MEETING_AUDIO_TRANSCRIPTION_JOB_TYPE: "meeting-audio.transcribe",
  runMeetingAudioAssetTranscription: runMeetingAudioAssetTranscriptionMock,
  getWorkspaceDigestSettings: getWorkspaceDigestSettingsMock,
  getNewspaperLocalDateParts: getNewspaperLocalDatePartsMock,
  meetingIdFromWorkflowJobPayload: (payload: unknown) => (
    payload && typeof payload === "object" && !Array.isArray(payload) && typeof (payload as { meetingId?: unknown }).meetingId === "string"
      ? (payload as { meetingId: string }).meetingId
      : null
  ),
  meetingTranscriptProcessingStageForJobType: (type: string) => {
    if (type === "agent.meeting-summary") return "SUMMARIZING";
    if (type === "meeting.insights.extract") return "EXTRACTING_INSIGHTS";
    if (type === "agent.action-extraction" || type === "meeting.summary.post") return "SYNCING_OUTPUTS";
    if (type === "knowledge.sync.meeting") return "INDEXING_BRAIN";
    return null;
  },
  recordMeetingTranscriptProcessingStage: recordMeetingTranscriptProcessingStageMock,
  markMeetingTranscriptProcessingReady: markMeetingTranscriptProcessingReadyMock,
  createNotificationIntent: createNotificationIntentMock,
  deliverNotificationDelivery: deliverNotificationDeliveryMock,
  NOTIFICATION_DELIVERY_JOB_TYPE: "notification.delivery",
  CRM_INQUIRY_ACKNOWLEDGEMENT_JOB_TYPE: "email.crm-inquiry-acknowledgement",
  sendCrmInquiryAcknowledgement: sendCrmInquiryAcknowledgementMock,
  isHumanNewspaperRecipientIdentity: (identity: { kind?: string | null; user?: { email?: string | null; displayName?: string | null } | null; email?: string | null; displayName?: string | null }) => {
    const user = identity.user ?? identity;
    const email = user.email?.trim().toLowerCase() ?? "";
    const displayName = user.displayName?.trim().toLowerCase() ?? "";
    if (identity.kind === "SYSTEM") return false;
    return Boolean(email) && !email.startsWith("system+") && !email.startsWith("support+") && displayName !== "corgtex support";
  },
  isNewspaperScheduleDue: isNewspaperScheduleDueMock,
  getNewspaperDueOccurrence: getNewspaperDueOccurrenceMock,
}));

import { dispatchPendingEvents, runPendingJobs, scheduleDailyJobs, schedulePeriodicJobs } from "./outbox";
import { createWebhookDeliveries } from "@corgtex/domain";
import { resetWorkflowJobMetricsForTest, snapshotWorkflowJobMetrics } from "./job-metrics";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function resetCreateManyMock() {
  txMock.workflowJob.createMany.mockReset().mockImplementation(async (params: { data: unknown[] }) => ({
    count: params.data.length,
  }));
}

function createdWorkflowJobs() {
  return txMock.workflowJob.createMany.mock.calls.flatMap(([params]) => params.data);
}

afterEach(() => {
  vi.useRealTimers();
  delete process.env.WORKER_DAILY_JOB_START_HOUR_UTC;
});

describe("rejected action sync dispatch", () => {
  it.each([
    [{}, { decodeStatus: "invalid", reason: "actionId must be a nonempty string" }],
    [{ eventVersion: 2 }, { decodeStatus: "unsupported-version", version: 2 }],
  ])("warns without dropping generic triage or leaking payload text %j", async (version, rejection) => {
    const event = { id: "event-inbound", workspaceId: "ws-1", type: "action.created", aggregateType: null, aggregateId: null,
      payload: { message: "Synthetic private payload text", inboundWebhookId: "inbound-1", source: "generic", ...version },
      attempts: 1, createdAt: new Date("2026-11-05T06:02:00Z") };
    prismaMock.$transaction.mockReset().mockImplementation(async (callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
    txMock.$queryRaw.mockReset().mockResolvedValueOnce([event]);
    txMock.workflowJob.upsert.mockReset().mockResolvedValue({ id: "triage-job" });
    txMock.event.update.mockReset().mockResolvedValue({ id: event.id });
    vi.mocked(createWebhookDeliveries).mockReset().mockResolvedValue([]);
    loggerMock.warn.mockReset();

    await expect(dispatchPendingEvents("worker-1", 1)).resolves.toBe(1);
    expect(loggerMock.warn).toHaveBeenCalledExactlyOnceWith("action_event_sync_rejected", {
      eventId: event.id, eventType: event.type, workspaceId: event.workspaceId, ...rejection,
    });
    expect(JSON.stringify(loggerMock.warn.mock.calls)).not.toContain("Synthetic private payload text");
    expect(txMock.workflowJob.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { dedupeKey: "ws-1:triage:2026-11-05T06:00:00.000Z" },
      create: expect.objectContaining({ type: "agent.inbox-triage", eventId: event.id }),
    }));
    expect(createWebhookDeliveries).toHaveBeenCalledWith(txMock, expect.objectContaining({
      payload: expect.objectContaining({ payload: event.payload }),
    }));
    expect(txMock.event.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "DISPATCHED" }) }));
  });
});

describe("runPendingJobs", () => {
  describe("generic attempt settlement", () => {
    it.each(["current-success", "current-error", "other-worker-success", "other-worker-error", "same-worker-success", "same-worker-error", "long-running-success", "long-running-error", "recovery-required"])("fences %s", async mode => {
      const now = new Date(Date.now() - (mode.startsWith("long-running") ? 6 * 60_000 : 0));
      const row = { id: "generic-job", workspaceId: "ws-1", type: "agent.inbox-triage",
        payload: {}, attempts: 1, status: "RUNNING", lockedBy: "worker-1", lockedAt: now, startedAt: now };
      const claim = structuredClone(row);
      txMock.$queryRaw.mockResolvedValue([claim]);
      const held = deferred();
      const entered = deferred();
      runAgentWorkflowJobMock.mockImplementation(async () => {
        entered.resolve();
        await held.promise;
        if (mode === "recovery-required") throw Object.assign(new Error("Reconcile interrupted execution."), {code: "AGENT_RUN_RECOVERY_REQUIRED"});
        if (mode.endsWith("error")) throw new Error("Old attempt failed");
      });
      const apply = async ({where, data}: any) => {
        const matches = Object.entries(where).every(([key, value]) => {
          if (key === "lockedAt") return row.lockedAt.getTime() === (value as Date).getTime();
          if (key === "startedAt") return row.startedAt.getTime() === (value as Date).getTime();
          return row[key as keyof typeof row] === value;
        });
        if (matches) Object.assign(row, data);
        return {count: matches ? 1 : 0};
      };
      prismaMock.workflowJob.updateMany.mockImplementation(apply);
      prismaMock.workflowJob.update.mockImplementation(async ({data}) => { Object.assign(row, data); return row; });
      const pending = runPendingJobs("worker-1", 1);
      await entered.promise;
      expect(row.status).toBe("RUNNING");
      if (mode.startsWith("other-worker") || mode.startsWith("same-worker")) {
        row.attempts++;
        if (mode.startsWith("other-worker")) row.lockedBy = "worker-2";
      }
      const replacement = structuredClone(row);
      held.resolve();
      await pending;
      if (mode === "recovery-required") expect(row.status).toBe("FAILED");
      else if (mode.startsWith("current") || mode.startsWith("long-running")) expect(row.status).toBe(mode.endsWith("error") ? "PENDING" : "COMPLETED");
      else expect(row).toEqual(replacement);
      expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
    });
  });
  describe.each(["oauth.documents.sync", "oauth.email.sync", "knowledge.sync.event"])("%s original claim settlement", type => {
    it.each(["current", "takeover-success", "takeover-error", "renewed-success", "renewed-error"])("retains the original recipe and fences %s", async mode => {
      if (mode.startsWith("renewed")) vi.useFakeTimers();
      txMock.workflowJob.updateMany.mockClear();
      const row = {id: "oauth-job", workspaceId: "ws-1", type, payload: {connectionId: "conn-1"}, attempts: 1,
        status: "RUNNING", lockedBy: "worker-1", lockedAt: new Date(), startedAt: new Date()};
      const original = structuredClone(row);
      let acknowledged = original.lockedAt;
      txMock.$queryRaw.mockImplementation(async () => [structuredClone(row)]);
      txMock.$queryRaw.mockResolvedValueOnce([structuredClone(row)]);
      const apply = ({where, data}: any) => {
        const matches = Object.entries(where).every(([key, value]: [string, any]) => {
          const actual = row[key as keyof typeof row];
          if (value && typeof value === "object" && !(value instanceof Date)) {
            return (!Object.hasOwn(value, "equals") || JSON.stringify(actual) === JSON.stringify(value.equals))
              && (!Object.hasOwn(value, "gt") || Number(actual) > Number(value.gt));
          }
          return JSON.stringify(actual) === JSON.stringify(value);
        });
        if (matches) Object.assign(row, data);
        return {count: Number(matches)};
      };
      prismaMock.workflowJob.update.mockImplementation(async args => {apply(args); return row;});
      prismaMock.workflowJob.updateMany.mockImplementation(async args => apply(args));
      txMock.workflowJob.updateMany.mockImplementation(async args => apply(args));
      oauthSyncMock.mockImplementationOnce(async () => {
        if (mode.startsWith("renewed")) {
          await vi.advanceTimersByTimeAsync(7 * 60_000);
          acknowledged = row.lockedAt;
          expect(acknowledged.getTime()).toBeGreaterThan(original.lockedAt.getTime());
          if (mode === "renewed-error") throw new Error("Provider failed after renewal");
          return;
        }
        if (mode !== "current") {row.attempts = 2; row.lockedAt = new Date(Date.now()+1);}
        if (mode === "takeover-error") throw new Error("Old worker failed");
      });
      await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
      expect(oauthSyncMock).toHaveBeenCalledWith("oauth-job", original.payload, "ws-1", expect.objectContaining(original));
      expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
      if (mode.startsWith("takeover")) {
        expect(txMock.workflowJob.updateMany).not.toHaveBeenCalled();
        expect(loggerMock.warn).toHaveBeenCalledWith("workflow_job_processed", expect.objectContaining({outcome: "failed"}));
      } else {
      expect(txMock.workflowJob.updateMany).toHaveBeenCalledWith({where: expect.objectContaining({
        id: original.id, workspaceId: original.workspaceId, type, attempts: 1, lockedBy: "worker-1", startedAt: original.startedAt,
        payload: {equals: original.payload}, lockedAt: {equals: acknowledged, gt: expect.any(Date)},
      }), data: expect.any(Object)});
      }
      expect(row).toMatchObject(mode === "current" || mode === "renewed-success" ? {status: "COMPLETED", lockedBy: null}
        : mode === "renewed-error" ? {status: "PENDING", lockedBy: null}
        : {status: "RUNNING", attempts: 2, lockedBy: "worker-1"});
      if (mode.startsWith("renewed")) expect(vi.getTimerCount()).toBe(0);
    });
  });

  it.each([
    { prompt: "Budget policy", sourceAgentRunId: "old-run" },
    { triggerType: "MANUAL", feedbackInputId: "feedback", priorRunSnapshotId: "snapshot" },
  ])("retries feedback jobs skipped before creating a run (%j)", async payload => {
    txMock.$queryRaw.mockResolvedValueOnce([{
      id: "feedback-job", workspaceId: "ws-1", type: "agent.proposal-drafting",
      payload, attempts: 1,
    }]);
    runAgentWorkflowJobMock.mockResolvedValue({ skipped: true, reason: "kill_switch" });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "feedback-job" }),
      data: expect.objectContaining({ status: "PENDING", error: "Agent feedback continuation did not reach a review checkpoint." }),
    });
  });

  it("does not retry a recovered run after the reviewer has already answered", async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{
      id: "answered", workspaceId: "ws-1", type: "agent.proposal-drafting",
      payload: { feedbackInputId: "feedback", priorRunSnapshotId: "snapshot" }, attempts: 2,
    }]);
    runAgentWorkflowJobMock.mockResolvedValue({ status: "COMPLETED" });
    await runPendingJobs("worker-1", 1);
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "answered" }),
      data: expect.objectContaining({ status: "COMPLETED" }),
    });
  });

  it.each(["agent.brain-source-regenerate", "agent.brain-article-variant", "agent.graph-source-variant"])("does not complete a %s claim superseded before generation", async type => {
    txMock.$queryRaw.mockResolvedValueOnce([{
      id: "job-old", workspaceId: "ws-1", type, payload: {}, attempts: 1,
    }]);
    runAgentWorkflowJobMock.mockResolvedValue({ phase: "SUPERSEDED" });
    prismaMock.workflowJob.updateMany.mockClear();

    await expect(runPendingJobs("worker-old", 1)).resolves.toBe(1);

    expect(runAgentWorkflowJobMock).toHaveBeenCalledWith(expect.objectContaining({ id: "job-old", attempts: 1 }), "worker-old");
    expect(prismaMock.workflowJob.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
  });

  describe.each(["agent.brain-article-variant", "agent.graph-source-variant"])("%s claim finalization", type => {
    function claimedRow() {
      const row = { id: "variant-job", workspaceId: "ws-1", type, payload: { phase: "PENDING" },
        attempts: 1, status: "RUNNING", lockedBy: "worker-1", lockedAt: new Date(), startedAt: new Date(), error: null };
      txMock.$queryRaw.mockResolvedValueOnce([structuredClone(row)]);
      // Apply the actual outbox update predicate to a separate persisted row.
      // An unconditional update therefore reproduces replacement clobbering.
      const apply = ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const matches = Object.entries(where).every(([key, value]) => row[key as keyof typeof row] === value);
        if (matches) Object.assign(row, data);
        return { count: Number(matches) };
      };
      prismaMock.workflowJob.update.mockImplementation(async args => { apply(args); return row; });
      prismaMock.workflowJob.updateMany.mockImplementation(async args => apply(args));
      return row;
    }

    it.each(["SUPERSEDED", "APPLIED", "ERROR"])("preserves a replacement attempt after stale %s returns", async phase => {
      const row = claimedRow(); let replacement: typeof row;
      runAgentWorkflowJobMock.mockImplementationOnce(async () => {
        // Reclaim under the same worker identity: owner alone is insufficient.
        row.attempts = 2; row.lockedAt = new Date(Date.now() + 1);
        row.payload = { phase: "GENERATING" }; replacement = structuredClone(row);
        if (phase === "ERROR") throw new Error("Old model call failed");
        return { phase };
      });
      await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
      expect(row).toEqual(replacement!);
      expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
      if (phase === "SUPERSEDED") expect(prismaMock.workflowJob.updateMany).not.toHaveBeenCalled();
      else expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
        where: { id: "variant-job", workspaceId: "ws-1", type, status: "RUNNING", lockedBy: "worker-1", attempts: 1 },
        data: expect.objectContaining({ status: phase === "ERROR" ? "PENDING" : "COMPLETED" }),
      });
    });

    it.each(["APPLIED", "STALE", "ERROR"])("finalizes the current attempt after %s with its updated recipe", async phase => {
      const row = claimedRow();
      runAgentWorkflowJobMock.mockImplementationOnce(async () => {
        row.payload = { phase: "GENERATING" };
        if (phase === "ERROR") throw new Error("Current model call failed");
        return { phase };
      });
      await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
      expect(row).toMatchObject({ attempts: 1, status: phase === "ERROR" ? "PENDING" : "COMPLETED",
        lockedBy: null, lockedAt: null, payload: { phase: "GENERATING" } });
      expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
      expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
        where: { id: "variant-job", workspaceId: "ws-1", type, status: "RUNNING", lockedBy: "worker-1", attempts: 1 },
        data: expect.objectContaining({ status: phase === "ERROR" ? "PENDING" : "COMPLETED" }),
      });
    });
  });

  it.each([null, { workspaceId: "ws-1", revokedAt: new Date(), client: { isActive: true } },
    { workspaceId: "foreign", revokedAt: null, client: { isActive: true } },
    { workspaceId: "ws-1", revokedAt: null, client: { isActive: false } }])("rejects disconnected MCP provenance before the actual worker handler %j", async token => {
    const current = token && { ...token, scopes: ["workspace:read"], refreshExpiresAt: null };
    prismaMock.mcpOAuthAccessToken.findUnique.mockResolvedValue(current);
    txMock.mcpOAuthAccessToken.findUnique.mockResolvedValue(current);
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "mcp-job", workspaceId: "ws-1", type: "agent.meeting-summary",
      payload: { meetingId: "meeting-1" }, attempts: 1, mcpOrigin: { kind: "oauth", id: "connection-A", workspaceId: "ws-1",
        scopeHash: mcpScopesHash(["workspace:read"]), grantEpoch: "0" } }]).mockResolvedValue([{ epoch: 0n }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runAgentWorkflowJobMock).not.toHaveBeenCalled();
    expect(recordMeetingTranscriptProcessingStageMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "mcp-job", workspaceId: "ws-1", type: "agent.meeting-summary", status: "RUNNING", lockedBy: "worker-1", attempts: 1, payload: { equals: { meetingId: "meeting-1" } }, lockedAt: { gt: expect.any(Date) } }), data: expect.objectContaining({ status: "FAILED" }),
    }));
  });
  it("rejects a queued OAuth origin that predates the grant epoch", async () => {
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "legacy-mcp-job", workspaceId: "ws-1", type: "agent.meeting-summary",
      payload: { meetingId: "meeting-1" }, attempts: 1, mcpOrigin: { kind: "oauth", id: "connection-A", workspaceId: "ws-1",
        scopeHash: mcpScopesHash(["workspace:read"]) } }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runAgentWorkflowJobMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "legacy-mcp-job", workspaceId: "ws-1", type: "agent.meeting-summary", status: "RUNNING", lockedBy: "worker-1", attempts: 1, payload: { equals: { meetingId: "meeting-1" } }, lockedAt: { gt: expect.any(Date) } }), data: expect.objectContaining({ status: "FAILED" }),
    }));
  });
  it.each([null, { isActive: false, role: "FULL", version: 1 }, { isActive: true, role: "SETUP", version: 1 },
    { isActive: true, role: "FULL", version: 3 }])("rejects revoked support provenance before handler/progress %j", async (grant) => {
    prismaMock.workspaceSupportGrant.findUnique.mockResolvedValue(grant);
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "support-job", workspaceId: "ws-1", type: "agent.meeting-summary",
      payload: { meetingId: "meeting-1" }, attempts: 1, supportOriginUserId: "support-1", supportGrantVersion: 1 }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runAgentWorkflowJobMock).not.toHaveBeenCalled();
    expect(recordMeetingTranscriptProcessingStageMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "support-job", workspaceId: "ws-1", type: "agent.meeting-summary", status: "RUNNING", lockedBy: "worker-1", attempts: 1, payload: { equals: { meetingId: "meeting-1" } }, lockedAt: { gt: expect.any(Date) } }), data: expect.objectContaining({ status: "FAILED" }),
    }));
  });
  beforeEach(() => {
    prismaMock.$transaction.mockReset().mockImplementation(async (callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
    prismaMock.workflowJob.findFirst.mockReset().mockResolvedValue(null);
    prismaMock.workflowJob.updateMany.mockReset().mockResolvedValue({ count: 1 });
    prismaMock.workflowJob.update.mockReset().mockResolvedValue({ id: "job-1" });
    prismaMock.workflowJob.upsert.mockReset().mockResolvedValue({ id: "job-next" });
    prismaMock.meetingSeries.findMany.mockReset().mockResolvedValue([]);
    prismaMock.workspace.findMany.mockReset().mockResolvedValue([]);
    prismaMock.member.findMany.mockReset().mockResolvedValue([]);
    prismaMock.externalDataSource.findMany.mockReset().mockResolvedValue([]);
    prismaMock.communicationInstallation.findMany.mockReset().mockResolvedValue([]);
    prismaMock.communicationInstallation.updateMany.mockReset().mockResolvedValue({ count: 1 });
    prismaMock.customerDeployment.findMany.mockReset().mockResolvedValue([]);
    prismaMock.appRuntime.findMany.mockReset().mockResolvedValue([]);
    txMock.$queryRaw.mockReset().mockResolvedValue([]);
    txMock.workflowJob.upsert.mockReset().mockResolvedValue({ id: "job-1" });
    resetCreateManyMock();
    runAgentWorkflowJobMock.mockReset();
    runDailyDigestMock.mockReset().mockResolvedValue({ success: true });
    runSlackAgentMock.mockReset();
    runSlackContextSummaryMock.mockReset().mockResolvedValue({ summarized: true });
    runSlackProactiveScanMock.mockReset().mockResolvedValue({ agendaJobs: 0, nudges: 0, drafts: 0 });
    sendDemoWelcomeNewspaperMock.mockReset().mockResolvedValue({ success: true });
    processSlackInboundEventMock.mockReset();
    captureReferencesForSourceMock.mockReset().mockResolvedValue({ captured: 1 });
    purgeExpiredCommunicationMessagesMock.mockReset();
    syncSlackPublicArchiveForWorkspaceMock.mockReset();
    runMeetingAgendaThreadEditMock.mockReset();
    runMeetingAgendaPreparationMock.mockReset().mockResolvedValue({ posted: 0 });
    ensureMeetingSeriesOccurrencesMock.mockReset().mockResolvedValue({ meetingCount: 0, createdCount: 0 });
    runControlPlaneClientMigrationWorkerVerificationJobMock.mockReset().mockResolvedValue({ id: "mig-1", status: "import_verified" });
    runControlPlaneFleetSnapshotJobMock.mockReset().mockResolvedValue({ refreshed: true });
    runControlPlaneReleaseDeployJobMock.mockReset().mockResolvedValue({ status: "deployed" });
    runEnterpriseAppHealthCheckJobMock.mockReset().mockResolvedValue({ status: "ok" });
    syncRecorderCalendarSourceMock.mockReset().mockResolvedValue({ action: "synced" });
    runMeetingAudioAssetTranscriptionMock.mockReset().mockResolvedValue({ status: "ingested", meetingId: "meeting-1" });
    getWorkspaceDigestSettingsMock.mockReset().mockResolvedValue(new Map());
    recordMeetingTranscriptProcessingStageMock.mockReset().mockResolvedValue(undefined);
    markMeetingTranscriptProcessingReadyMock.mockReset().mockResolvedValue(undefined);
    deliverNotificationDeliveryMock.mockReset().mockResolvedValue({ status: "SENT" });
    sendCrmInquiryAcknowledgementMock.mockReset().mockResolvedValue({
      status: "SENT",
      providerMessageId: "resend-1",
    });
    createNotificationIntentMock.mockReset().mockResolvedValue({ count: 1 });
    runFinanceReportImportExtractionJobMock.mockReset().mockResolvedValue({ skipped: false });
    getNewspaperLocalDatePartsMock.mockReset().mockReturnValue({
      dateKey: "2026-04-29",
      weekday: "WEDNESDAY",
      hour: 20,
      minute: 15,
      timeZone: "UTC",
    });
    isNewspaperScheduleDueMock.mockReset().mockReturnValue(true);
    getNewspaperDueOccurrenceMock.mockReset().mockReturnValue(null);
    loggerMock.info.mockReset();
    loggerMock.warn.mockReset();
    resetWorkflowJobMetricsForTest();
  });

  it("requeues agent jobs when execution is skipped by the concurrency gate", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "agent.proposal-drafting",
        payload: { meetingId: "meeting-1" },
        attempts: 1,
      },
    ]);
    runAgentWorkflowJobMock.mockResolvedValue({
      skipped: true,
      reason: "concurrency_limit",
    });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runAgentWorkflowJobMock).toHaveBeenCalledWith({
      id: "job-1",
      workspaceId: "ws-1",
      type: "agent.proposal-drafting",
      payload: { meetingId: "meeting-1" },
      attempts: 1,
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "PENDING",
        error: "Agent concurrency limit reached.",
        lockedAt: null,
        lockedBy: null,
      }),
    });
  });

  it("does not run a Meeting handler or progress from current-looking labels without its database claim", async () => {
    const job = { id: "missing-meeting-claim", workspaceId: "ws-1", type: "agent.meeting-summary",
      payload: { meetingId: "meeting-1" }, attempts: 1, lockedBy: "worker-1", lockedAt: new Date() };
    txMock.$queryRaw.mockResolvedValueOnce([job]);
    prismaMock.workflowJob.findFirst.mockResolvedValue(null);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runAgentWorkflowJobMock).not.toHaveBeenCalled();
    expect(recordMeetingTranscriptProcessingStageMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.update).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: { id: job.id, workspaceId: job.workspaceId, type: job.type, status: "RUNNING",
        lockedBy: "worker-1", attempts: 1, payload: { equals: job.payload }, lockedAt: { gt: expect.any(Date) } },
      data: expect.objectContaining({ status: "PENDING", error: "The claimed workflow does not select this Meeting." }),
    });
  });

  it("dispatches only a well-formed Finance report extraction job", async () => {
    const lockedAt = new Date();
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "job-1", workspaceId: "ws-1",
      type: "finance-report-import.extract", payload: { batchId: "batch-1" }, attempts: 5, lockedBy: "worker-1", lockedAt }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runFinanceReportImportExtractionJobMock).toHaveBeenCalledWith({ workspaceId: "ws-1",
      batchId: "batch-1", workflowJobId: "job-1", attempts: 5, isFinalAttempt: true, expectedLease: { lockedBy: "worker-1", lockedAt } });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({ status: "COMPLETED" }) }));
    vi.clearAllMocks();
    prismaMock.workflowJob.update.mockResolvedValue({ id: "job-2" });
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "job-2", workspaceId: "ws-1",
      type: "finance-report-import.extract", payload: null, attempts: 1 }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runFinanceReportImportExtractionJobMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "job-2" }),
      data: expect.objectContaining({ status: "PENDING" }) }));
  });

  it("dispatches only a well-formed Finance report interpretation job", async () => {
    const lockedAt = new Date();
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "job-1", workspaceId: "ws-1", type: "finance-report-import.interpret",
      payload: { batchId: "batch-1", expectedVersion: 3 }, attempts: 5, lockedBy: "worker-1", lockedAt }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runFinanceReportImportProposalJobMock).toHaveBeenCalledWith({ workspaceId: "ws-1", batchId: "batch-1",
      expectedVersion: 3, workflowJobId: "job-1", attempts: 5, isFinalAttempt: true, expectedLease: { lockedBy: "worker-1", lockedAt } });
    vi.clearAllMocks(); prismaMock.workflowJob.update.mockResolvedValue({ id: "job-2" });
    txMock.$queryRaw.mockResolvedValueOnce([{ id: "job-2", workspaceId: "ws-1", type: "finance-report-import.interpret", payload: { batchId: "batch-1" }, attempts: 1 }]);
    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);
    expect(runFinanceReportImportProposalJobMock).not.toHaveBeenCalled();
  });

  it("records meeting transcript progress around completed summary-post jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting.summary.post",
        payload: { meetingId: "meeting-1" },
        attempts: 1,
      },
    ]);
    runAgentWorkflowJobMock.mockResolvedValue({ meetingId: "meeting-1" });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(recordMeetingTranscriptProcessingStageMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      workspaceId: "ws-1",
      meetingId: "meeting-1",
      stage: "SYNCING_OUTPUTS",
      status: "ACTIVE",
      workflowJobId: "job-1",
      workflowJobType: "meeting.summary.post",
      workflowJobStatus: "RUNNING",
    }));
    expect(recordMeetingTranscriptProcessingStageMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      workspaceId: "ws-1",
      meetingId: "meeting-1",
      stage: "SYNCING_OUTPUTS",
      status: "COMPLETED",
      workflowJobId: "job-1",
      workflowJobType: "meeting.summary.post",
      workflowJobStatus: "COMPLETED",
    }));
  });

  it("dispatches Slack communication event jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-1" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(processSlackInboundEventMock).toHaveBeenCalledWith("inbound-1");
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches external resource capture jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "external-resource.capture-source",
        payload: { sourceType: "SLACK_MESSAGE", sourceId: "message-1" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(captureReferencesForSourceMock).toHaveBeenCalledWith("SLACK_MESSAGE", "message-1");
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches meeting audio transcription jobs", async () => {
    const lockedAt = new Date("2026-10-13T12:00:00Z");
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting-audio.transcribe",
        payload: { audioAssetId: "audio-1" },
        attempts: 1, lockedBy: "worker-1", lockedAt, startedAt: lockedAt,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    // Every eligibility/reclaim predicate in the exclusive SQL turn must keep
    // audio in the UTC-clock lane, including the final UPDATE recheck.
    const [strings, ...values] = txMock.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...Array<{sql?: string}>];
    const claimSql = strings.map((part, index) => part + (values[index]?.sql ?? "")).join("");
    const clockFamilies = [...claimSql.matchAll(/job\.type (?:NOT )?IN \(([^)]+)\)/g)]
      .filter(match => match[1].includes("agent.action-extraction"));
    expect(clockFamilies.length).toBeGreaterThan(4);
    expect(clockFamilies.every(match => match[1].includes("meeting-audio.transcribe"))).toBe(true);

    expect(runMeetingAudioAssetTranscriptionMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      audioAssetId: "audio-1",
      workflowJobId: "job-1",
      expectedLease: { attempts: 1, lockedBy: "worker-1", lockedAt },
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1", workspaceId: "ws-1", type: "meeting-audio.transcribe",
        status: "RUNNING", attempts: 1, lockedBy: "worker-1", startedAt: lockedAt,
        payload: { equals: { audioAssetId: "audio-1" } }, lockedAt: { gt: expect.any(Date) } }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("starts independent jobs concurrently when the cap allows it", async () => {
    const firstJob = deferred();
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-1" },
        attempts: 1,
      },
      {
        id: "job-2",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-2" },
        attempts: 1,
      },
    ]);
    processSlackInboundEventMock.mockImplementation((inboundEventId: string) => (
      inboundEventId === "inbound-1" ? firstJob.promise : Promise.resolve()
    ));

    const pendingRun = runPendingJobs("worker-1", 2, 2);

    await vi.waitFor(() => {
      expect(processSlackInboundEventMock).toHaveBeenCalledTimes(2);
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-2" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });

    firstJob.resolve();
    await expect(pendingRun).resolves.toBe(2);
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("does not start more jobs than the concurrency cap", async () => {
    const firstJob = deferred();
    const secondJob = deferred();
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-1" },
        attempts: 1,
      },
      {
        id: "job-2",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-2" },
        attempts: 1,
      },
      {
        id: "job-3",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-3" },
        attempts: 1,
      },
    ]);
    processSlackInboundEventMock.mockImplementation((inboundEventId: string) => {
      if (inboundEventId === "inbound-1") return firstJob.promise;
      if (inboundEventId === "inbound-2") return secondJob.promise;
      return Promise.resolve();
    });

    const pendingRun = runPendingJobs("worker-1", 3, 2);

    await vi.waitFor(() => {
      expect(processSlackInboundEventMock).toHaveBeenCalledTimes(2);
    });
    expect(processSlackInboundEventMock).not.toHaveBeenCalledWith("inbound-3");

    firstJob.resolve();
    await vi.waitFor(() => {
      expect(processSlackInboundEventMock).toHaveBeenCalledWith("inbound-3");
    });
    secondJob.resolve();

    await expect(pendingRun).resolves.toBe(3);
  });

  it("logs per-job timing and a completed outcome for successful jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-1" },
        attempts: 2,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(loggerMock.info).toHaveBeenCalledWith("workflow_job_processed", expect.objectContaining({
      workerId: "worker-1",
      jobId: "job-1",
      type: "communication.slack.event",
      workspaceId: "ws-1",
      attempts: 2,
      outcome: "completed",
      durationMs: expect.any(Number),
    }));
    expect(loggerMock.warn).not.toHaveBeenCalled();
    expect(snapshotWorkflowJobMetrics()).toEqual([
      expect.objectContaining({
        type: "communication.slack.event",
        outcome: "completed",
        count: 1,
        durationMsSum: expect.any(Number),
      }),
    ]);
  });

  it("logs per-job timing and a failed outcome when a job throws", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.event",
        payload: { inboundEventId: "inbound-1" },
        attempts: 1,
      },
    ]);
    processSlackInboundEventMock.mockRejectedValueOnce(new Error("boom"));

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(loggerMock.warn).toHaveBeenCalledWith("workflow_job_processed", expect.objectContaining({
      workerId: "worker-1",
      jobId: "job-1",
      type: "communication.slack.event",
      outcome: "failed",
      error: "boom",
      durationMs: expect.any(Number),
    }));
    expect(loggerMock.info).not.toHaveBeenCalledWith("workflow_job_processed", expect.anything());
    expect(snapshotWorkflowJobMetrics()).toEqual([
      expect.objectContaining({
        type: "communication.slack.event",
        outcome: "failed",
        count: 1,
        durationMsSum: expect.any(Number),
      }),
    ]);
  });

  it("dispatches recorder calendar sync jobs and schedules the recurring follow-up", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting-recorders.calendar.sync",
        payload: { sourceId: "source-1" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(syncRecorderCalendarSourceMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: "source-1",
      workflowJobId: "job-1",
    });
    expect(prismaMock.workflowJob.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        workspaceId: "ws-1",
        type: "meeting-recorders.calendar.sync",
        payload: { sourceId: "source-1", reason: "recurring" },
      }),
    }));
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("does not schedule recurring recorder calendar sync jobs for unavailable sources", async () => {
    syncRecorderCalendarSourceMock.mockResolvedValueOnce({ action: "skipped", reason: "source_unavailable" });
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting-recorders.calendar.sync",
        payload: { sourceId: "source-disabled" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(syncRecorderCalendarSourceMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      sourceId: "source-disabled",
      workflowJobId: "job-1",
    });
    expect(prismaMock.workflowJob.upsert).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("keeps recorder calendar sync recurrence alive after provider failures", async () => {
    syncRecorderCalendarSourceMock.mockRejectedValueOnce(new Error("Microsoft Graph unavailable"));
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting-recorders.calendar.sync",
        payload: { sourceId: "source-flaky" },
        attempts: 5,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(prismaMock.workflowJob.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        workspaceId: "ws-1",
        type: "meeting-recorders.calendar.sync",
        payload: { sourceId: "source-flaky", reason: "recurring" },
      }),
    }));
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "FAILED",
        error: "Microsoft Graph unavailable",
      }),
    });
  });

  it("dispatches control-plane fleet snapshot jobs without a workspace id", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: null,
        type: "control-plane.fleet-snapshot",
        payload: {
          deploymentId: "inst-1",
          snapshotKinds: ["HEALTH", "RELEASE"],
          reason: "Scheduled sweep.",
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runControlPlaneFleetSnapshotJobMock).toHaveBeenCalledWith({
      deploymentId: "inst-1",
      snapshotKinds: ["HEALTH", "RELEASE"],
      reason: "Scheduled sweep.",
      limit: null,
      concurrency: null,
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches control-plane deploy-latest jobs without a workspace id", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: null,
        type: "control-plane.release.deploy-latest",
        payload: {
          deploymentId: "inst-1",
          reason: "Queued rollout.",
          force: true,
          target: {
            releaseImageTag: "release-new",
            releaseVersion: "0.2.0",
            webImage: "ghcr.io/corgtex/web:new",
            workerImage: "ghcr.io/corgtex/worker:new",
          },
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runControlPlaneReleaseDeployJobMock).toHaveBeenCalledWith({
      deploymentId: "inst-1",
      reason: "Queued rollout.",
      force: true,
      target: {
        cloudProvider: "RAILWAY",
        releaseImageTag: "release-new",
        releaseVersion: "0.2.0",
        releaseGitSha: null,
        webImage: "ghcr.io/corgtex/web:new",
        workerImage: "ghcr.io/corgtex/worker:new",
        webRevision: null,
        workerRevision: null,
        migrationJobStatus: null,
        healthStatus: null,
      },
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches control-plane client migration verification jobs without a workspace id", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: null,
        type: "control-plane.client-migration.verify",
        payload: {
          migrationRunId: "mig-1",
          destinationDeploymentId: "dep-destination",
          verificationSummary: { verified: true },
          idMaps: [{ entityType: "Member", sourceId: "member-1", destinationId: "member-a" }],
          reason: "Queued worker verification.",
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runControlPlaneClientMigrationWorkerVerificationJobMock).toHaveBeenCalledWith({
      migrationRunId: "mig-1",
      destinationDeploymentId: "dep-destination",
      verificationSummary: { verified: true },
      idMaps: [{ entityType: "Member", sourceId: "member-1", destinationId: "member-a" }],
      reason: "Queued worker verification.",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("fails malformed control-plane client migration verification jobs without mutating migration state", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: null,
        type: "control-plane.client-migration.verify",
        payload: {
          destinationDeploymentId: "dep-destination",
        },
        attempts: 5,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runControlPlaneClientMigrationWorkerVerificationJobMock).not.toHaveBeenCalled();
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "FAILED",
        error: "Control Plane client migration verification job is missing migrationRunId.",
      }),
    });
  });

  it("dispatches demo welcome newspaper jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "email.demo-welcome-newspaper",
        payload: { demoLeadId: "lead-1" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(sendDemoWelcomeNewspaperMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      demoLeadId: "lead-1",
      workflowJobId: "job-1",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches notification delivery jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "notification.delivery",
        payload: { deliveryId: "delivery-1" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(deliverNotificationDeliveryMock).toHaveBeenCalledWith("delivery-1", "ws-1");
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches CRM inquiry acknowledgement jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([{
      id: "job-1",
      workspaceId: "ws-1",
      type: "email.crm-inquiry-acknowledgement",
      payload: { conversationId: "conversation-1" },
      attempts: 1,
    }]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(sendCrmInquiryAcknowledgementMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      conversationId: "conversation-1",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches Slack public archive jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.public-archive",
        payload: {},
        attempts: 1,
      },
    ]);
    syncSlackPublicArchiveForWorkspaceMock.mockResolvedValue({
      workspaceId: "ws-1",
      channelsSeen: 1,
      messagesUpserted: 1,
    });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(syncSlackPublicArchiveForWorkspaceMock).toHaveBeenCalledWith("ws-1");
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches enterprise app health check jobs without a workspace id", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: null,
        type: "enterprise-app.health.check",
        payload: {
          runtimeId: "runtime-1",
          reason: "Scheduled enterprise app health sweep.",
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runEnterpriseAppHealthCheckJobMock).toHaveBeenCalledWith({
      runtimeId: "runtime-1",
      reason: "Scheduled enterprise app health sweep.",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches Slack agent jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.agent",
        payload: {
          source: "slash_command",
          installationId: "install-1",
          workspaceId: "ws-1",
          actorUserId: "user-1",
          externalUserId: "U1",
          prompt: "Create an action",
        },
        attempts: 1,
      },
    ]);
    runSlackAgentMock.mockResolvedValue({ status: "COMPLETED" });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runSlackAgentMock).toHaveBeenCalledWith(expect.objectContaining({
      source: "slash_command",
      installationId: "install-1",
      workspaceId: "ws-1",
      actorUserId: "user-1",
      externalUserId: "U1",
      prompt: "Create an action",
      workflowJobId: "job-1",
    }));
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches Slack agenda edit jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting.agenda.edit",
        payload: {
          meetingId: "meeting-1",
          actorUserId: "user-1",
          installationId: "install-1",
          channelId: "C1",
          threadTs: "1710000000.000100",
          messageTs: "1710000001.000100",
          messageText: "Add Bob's detail",
        },
        attempts: 1,
      },
    ]);
    runMeetingAgendaThreadEditMock.mockResolvedValue({ edited: true });

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runMeetingAgendaThreadEditMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      workflowJobId: "job-1",
      meetingId: "meeting-1",
      actorUserId: "user-1",
      installationId: "install-1",
      channelId: "C1",
      threadTs: "1710000000.000100",
      messageTs: "1710000001.000100",
      messageText: "Add Bob's detail",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches meeting series materialization jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "meeting.series.materialize",
        payload: { reason: "daily-recurring-series-repair" },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(ensureMeetingSeriesOccurrencesMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      reason: "daily-recurring-series-repair",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches Slack context summary jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.context-summary",
        payload: {
          installationId: "install-1",
          channelId: "C1",
          threadTs: "1710000000.000100",
          dayISO: "2026-04-29",
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runSlackContextSummaryMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      workflowJobId: "job-1",
      installationId: "install-1",
      channelId: "C1",
      threadTs: "1710000000.000100",
      dayISO: "2026-04-29",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("dispatches Slack proactive scan jobs", async () => {
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.proactive-scan",
        payload: {
          installationId: "install-1",
        },
        attempts: 1,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(runSlackProactiveScanMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      workflowJobId: "job-1",
      installationId: "install-1",
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });

  it("marks Slack installations reauth-required when proactive scans fail with invalid_auth", async () => {
    const invalidAuthError = new Error("An API error occurred: invalid_auth");
    runSlackProactiveScanMock.mockRejectedValueOnce(invalidAuthError);
    txMock.$queryRaw.mockResolvedValue([
      {
        id: "job-1",
        workspaceId: "ws-1",
        type: "communication.slack.proactive-scan",
        payload: {
          installationId: "install-1",
        },
        attempts: 5,
      },
    ]);

    await expect(runPendingJobs("worker-1", 1)).resolves.toBe(1);

    expect(prismaMock.communicationInstallation.updateMany).toHaveBeenCalledWith({
      where: {
        id: "install-1",
        workspaceId: "ws-1",
        provider: "SLACK",
      },
      data: expect.objectContaining({
        status: "ERROR",
        disconnectedAt: expect.any(Date),
        lastError: "invalid_auth",
      }),
    });
    expect(prismaMock.workflowJob.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "job-1" }),
      data: expect.objectContaining({
        status: "COMPLETED",
      }),
    });
  });
});

describe("schedulePeriodicJobs", () => {
  beforeEach(() => {
    prismaMock.$transaction.mockReset().mockImplementation(async (callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
    txMock.workflowJob.upsert.mockReset().mockResolvedValue({ id: "job-1" });
    resetCreateManyMock();
    prismaMock.externalDataSource.findMany.mockReset().mockResolvedValue([]);
    prismaMock.communicationInstallation.findMany.mockReset().mockResolvedValue([
      { id: "install-1", workspaceId: "ws-1" },
    ]);
    prismaMock.customerDeployment.findMany.mockReset().mockResolvedValue([]);
    prismaMock.appRuntime.findMany.mockReset().mockResolvedValue([]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T20:15:00Z"));
  });

  it("schedules hourly proactive scans for public Slack installations", async () => {
    await expect(schedulePeriodicJobs()).resolves.toBe(1);

    expect(txMock.workflowJob.createMany).toHaveBeenCalledTimes(1);
    expect(txMock.workflowJob.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          workspaceId: "ws-1",
          type: "communication.slack.proactive-scan",
          payload: { installationId: "install-1" },
          dedupeKey: "install-1:slack-proactive-scan:493748",
        }),
      ]),
      skipDuplicates: true,
    });
  });

  it.each([0, 1])("reports %i newly inserted periodic jobs after deduplication", async (count) => {
    prismaMock.customerDeployment.findMany.mockResolvedValue([{ id: "inst-1" }]);
    txMock.workflowJob.createMany.mockResolvedValueOnce({ count });

    await expect(schedulePeriodicJobs()).resolves.toBe(count);
    expect(createdWorkflowJobs()).toHaveLength(2);
    expect(txMock.workflowJob.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
  });

  it("schedules bounded control-plane fleet snapshot jobs", async () => {
    prismaMock.communicationInstallation.findMany.mockResolvedValue([]);
    prismaMock.customerDeployment.findMany.mockResolvedValue([
      { id: "inst-1" },
      { id: "inst-2" },
    ]);

    await expect(schedulePeriodicJobs()).resolves.toBe(2);

    expect(prismaMock.customerDeployment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        customerAccountId: { not: null },
        deploymentStatus: { notIn: ["RETIRED", "SUSPENDED"] },
      },
      take: 50,
      select: { id: true },
    }));
    expect(txMock.workflowJob.createMany).toHaveBeenCalledTimes(1);
    expect(createdWorkflowJobs()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: null,
        eventId: null,
        type: "control-plane.fleet-snapshot",
        payload: expect.objectContaining({
          deploymentId: "inst-1",
          reason: "Scheduled Control Plane fleet sweep.",
        }),
        dedupeKey: "inst-1:control-plane-fleet-snapshot:493748",
      }),
    ]));
  });

  it("schedules bounded enterprise app health jobs", async () => {
    prismaMock.communicationInstallation.findMany.mockResolvedValue([]);
    prismaMock.appRuntime.findMany.mockResolvedValue([
      { id: "runtime-1" },
      { id: "runtime-2" },
    ]);

    await expect(schedulePeriodicJobs()).resolves.toBe(2);

    expect(prismaMock.appRuntime.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: { not: "DISABLED" },
        OR: [
          { healthUrl: { not: null } },
          { baseUrl: { not: null } },
        ],
      },
      take: 100,
      select: { id: true },
    }));
    expect(txMock.workflowJob.createMany).toHaveBeenCalledTimes(1);
    expect(createdWorkflowJobs()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: null,
        eventId: null,
        type: "enterprise-app.health.check",
        payload: expect.objectContaining({
          runtimeId: "runtime-1",
          reason: "Scheduled enterprise app health sweep.",
        }),
        dedupeKey: "runtime-1:enterprise-app-health:1974993",
      }),
    ]));
  });
});

describe("scheduleDailyJobs", () => {
  beforeEach(() => {
    loggerMock.info.mockReset();
    prismaMock.$transaction.mockReset().mockImplementation(async (callback: (tx: typeof txMock) => Promise<unknown>) => callback(txMock));
    prismaMock.workspace.findMany.mockReset().mockResolvedValue([
      { id: "ws-1" },
      { id: "ws-2" },
    ]);
    prismaMock.member.findMany.mockReset().mockResolvedValue([
      { workspaceId: "ws-1", newspaperCadence: null, user: { email: "member@example.com", displayName: "Member One" } },
    ]);
    prismaMock.communicationInstallation.findMany.mockReset().mockResolvedValue([
      { workspaceId: "ws-1" },
    ]);
    prismaMock.meetingSeries.findMany.mockReset().mockResolvedValue([]);
    txMock.workflowJob.upsert.mockReset().mockResolvedValue({ id: "job-1" });
    resetCreateManyMock();
    getWorkspaceDigestSettingsMock.mockReset().mockResolvedValue(new Map([
      ["ws-1", { enabled: true, cadence: "DAILY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
      ["ws-2", { enabled: false, cadence: "DAILY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
    ]));
    getNewspaperLocalDatePartsMock.mockReset().mockReturnValue({
      dateKey: "2026-04-29",
      weekday: "WEDNESDAY",
      hour: 20,
      minute: 15,
      timeZone: "UTC",
    });
    isNewspaperScheduleDueMock.mockReset().mockReturnValue(true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T20:15:00Z"));
  });

  it.each([0, 2])("reports %i newly inserted daily jobs after deduplication", async (count) => {
    txMock.workflowJob.createMany.mockResolvedValueOnce({ count });

    await expect(scheduleDailyJobs()).resolves.toBe(count);
    expect(createdWorkflowJobs()).toHaveLength(6);
    expect(txMock.workflowJob.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
    if (count === 0) {
      expect(loggerMock.info).not.toHaveBeenCalled();
    } else {
      expect(loggerMock.info).toHaveBeenCalledExactlyOnceWith("daily_jobs_scheduled", { insertedCount: count });
    }
  });

  it("does not report created jobs when the scheduling transaction fails", async () => {
    prismaMock.$transaction.mockRejectedValueOnce(new Error("transaction failed"));
    await expect(scheduleDailyJobs()).rejects.toThrow("transaction failed");
    expect(loggerMock.info).not.toHaveBeenCalled();
  });

  it("backs off deduplicated schedules and resumes normal polling when a new job is inserted", async () => {
    prismaMock.externalDataSource.findMany.mockResolvedValue([]);
    prismaMock.customerDeployment.findMany.mockResolvedValue([]);
    prismaMock.appRuntime.findMany.mockResolvedValue([]);
    txMock.workflowJob.createMany.mockResolvedValue({ count: 0 });
    let currentPollIntervalMs = 5_000;
    for (const expectedInterval of [10_000, 20_000, 30_000, 30_000]) {
      const outcome = getWorkerPollOutcome({
        dispatched: 0, eventBatchSize: 25, processed: 0, jobBatchSize: 25,
        scheduled: await scheduleDailyJobs(), scheduledPeriodic: await schedulePeriodicJobs(),
        scheduledDrip: 0, finalized: 0,
      });
      currentPollIntervalMs = getNextPollIntervalMs({
        outcome, pollIntervalMs: 5_000, maxPollIntervalMs: 30_000, currentPollIntervalMs,
      });
      expect(currentPollIntervalMs).toBe(expectedInterval);
    }

    txMock.workflowJob.createMany.mockResolvedValueOnce({ count: 1 });
    const outcome = getWorkerPollOutcome({
      dispatched: 0, eventBatchSize: 25, processed: 0, jobBatchSize: 25,
      scheduled: await scheduleDailyJobs(), scheduledPeriodic: await schedulePeriodicJobs(),
      scheduledDrip: 0, finalized: 0,
    });
    expect(getNextPollIntervalMs({
      outcome, pollIntervalMs: 5_000, maxPollIntervalMs: 30_000, currentPollIntervalMs,
    })).toBe(5_000);
  });

  it("does not schedule a broad archive for an installation with a reconnect hold", async () => {
    prismaMock.communicationInstallation.findMany.mockResolvedValue([
      {workspaceId: "ws-1", settings: {publicArchiveSyncEnabled: false}},
      {workspaceId: "ws-2", settings: {publicArchiveSyncEnabled: true}},
    ]);
    await scheduleDailyJobs();
    const archives = createdWorkflowJobs().filter((job: {type: string}) => job.type === "communication.slack.public-archive");
    expect(archives).toEqual([expect.objectContaining({workspaceId: "ws-2"})]);
  });

  it("schedules retention, digest, and Slack archive jobs once the daily window has opened", async () => {
    await expect(scheduleDailyJobs()).resolves.toBe(6);

    expect(txMock.workflowJob.createMany).toHaveBeenCalledTimes(1);
    expect(txMock.workflowJob.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          workspaceId: "ws-1",
          type: "communication.raw-retention",
          dedupeKey: "ws-1:communication-retention:2026-04-29",
        }),
        expect.objectContaining({
          workspaceId: "ws-2",
          type: "communication.raw-retention",
          dedupeKey: "ws-2:communication-retention:2026-04-29",
        }),
        expect.objectContaining({
          workspaceId: "ws-1",
          type: "brain.daily-digest",
          payload: { dateISO: "2026-04-29T20:15:00.000Z", dateKey: "2026-04-29", cadence: "DAILY" },
          dedupeKey: "ws-1:daily-digest:2026-04-29",
        }),
        expect.objectContaining({
          workspaceId: "ws-1",
          type: "communication.slack.public-archive",
          dedupeKey: "ws-1:slack-public-archive:2026-04-29",
        }),
      ]),
      skipDuplicates: true,
    });
  });

  it("schedules recurring meeting materialization once per workspace per day", async () => {
    prismaMock.meetingSeries.findMany.mockResolvedValue([
      { workspaceId: "ws-1" },
    ]);

    await expect(scheduleDailyJobs()).resolves.toBe(7);

    expect(prismaMock.meetingSeries.findMany).toHaveBeenCalledWith({
      where: {
        archivedAt: null,
        recurrenceRule: { not: null },
        workspace: { featureFlags: { none: { flag: "operator_import_inactive", enabled: true } } },
      },
      distinct: ["workspaceId"],
      select: { workspaceId: true },
    });
    expect(createdWorkflowJobs()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: "ws-1",
        type: "meeting.series.materialize",
        payload: { reason: "daily-recurring-series-repair" },
        dedupeKey: "meeting-series-materialize:ws-1:2026-04-29",
      }),
    ]));
  });

  it("does not schedule newspapers before the workspace local send time", async () => {
    vi.setSystemTime(new Date("2026-04-29T10:59:00Z"));
    isNewspaperScheduleDueMock.mockReturnValue(false);

    await expect(scheduleDailyJobs()).resolves.toBe(5);

    expect(createdWorkflowJobs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "brain.daily-digest",
      }),
    ]));
  });

  it("schedules weekly newspaper jobs on Monday UTC for weekly recipients", async () => {
    vi.setSystemTime(new Date("2026-05-04T20:15:00Z"));
    getNewspaperLocalDatePartsMock.mockReturnValue({
      dateKey: "2026-05-04",
      weekday: "MONDAY",
      hour: 20,
      minute: 15,
      timeZone: "UTC",
    });
    getWorkspaceDigestSettingsMock.mockResolvedValue(new Map([
      ["ws-1", { enabled: true, cadence: "WEEKLY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
      ["ws-2", { enabled: false, cadence: "WEEKLY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
    ]));

    await expect(scheduleDailyJobs()).resolves.toBe(9);

    expect(createdWorkflowJobs()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        workspaceId: "ws-1",
        type: "brain.daily-digest",
        payload: { dateISO: "2026-05-04T20:15:00.000Z", dateKey: "2026-05-04", cadence: "WEEKLY" },
        dedupeKey: "ws-1:weekly-digest:2026-05-04",
      }),
      expect.objectContaining({
        workspaceId: "ws-1",
        type: "brain.daily-digest",
        payload: { dateISO: "2026-05-04T20:15:00.000Z", dateKey: "2026-05-04", cadence: "DAILY" },
        dedupeKey: "ws-1:daily-digest:2026-05-04",
      }),
      expect.objectContaining({
        workspaceId: "ws-1",
        type: "context-graph.reconcile",
        dedupeKey: "ws-1:context-graph-reconcile:2026-05-04",
      }),
    ]));
  });

  it("binds five-minute newspaper payloads and dedupe to the occurrence date", async () => {
    vi.setSystemTime(new Date("2026-05-05T00:04:00Z"));
    getNewspaperDueOccurrenceMock.mockImplementation(({ cadence }) => ({
      cadence, dateKey: "2026-05-04", scheduledAt: new Date("2026-05-04T23:58:00Z"),
    }));
    getWorkspaceDigestSettingsMock.mockResolvedValue(new Map([
      ["ws-1", { enabled: true, cadence: "WEEKLY", weekday: "MONDAY", localTime: "23:58", timeZone: "UTC" }],
      ["ws-2", { enabled: false, cadence: "WEEKLY", weekday: "MONDAY", localTime: "23:58", timeZone: "UTC" }],
    ]));

    await scheduleDailyJobs({ schedulerCadenceMinutes: 5 });

    expect(isNewspaperScheduleDueMock).not.toHaveBeenCalled();
    expect(createdWorkflowJobs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "brain.daily-digest", dedupeKey: "ws-1:daily-digest:2026-05-04",
        payload: { dateISO: "2026-05-04T23:58:00.000Z", dateKey: "2026-05-04", cadence: "DAILY" } }),
      expect.objectContaining({ type: "brain.daily-digest", dedupeKey: "ws-1:weekly-digest:2026-05-04",
        payload: { dateISO: "2026-05-04T23:58:00.000Z", dateKey: "2026-05-04", cadence: "WEEKLY" } }),
    ]));
  });

  it("does not schedule newspapers when all effective cadences are off", async () => {
    getWorkspaceDigestSettingsMock.mockResolvedValue(new Map([
      ["ws-1", { enabled: true, cadence: "OFF", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
      ["ws-2", { enabled: false, cadence: "OFF", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
    ]));
    prismaMock.member.findMany.mockResolvedValue([
      { workspaceId: "ws-1", newspaperCadence: null, user: { email: "member@example.com", displayName: "Member One" } },
      { workspaceId: "ws-1", newspaperCadence: "OFF", user: { email: "off@example.com", displayName: "Off Member" } },
    ]);

    await expect(scheduleDailyJobs()).resolves.toBe(5);

    expect(createdWorkflowJobs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "brain.daily-digest",
      }),
    ]));

  });

  it("does not schedule newspaper jobs when workspace AI usage is paused", async () => {
    getWorkspaceDigestSettingsMock.mockResolvedValue(new Map([
      ["ws-1", { enabled: false, disabledReason: "ai_paused", cadence: "DAILY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
      ["ws-2", { enabled: false, cadence: "DAILY", weekday: "MONDAY", localTime: "08:00", timeZone: "UTC" }],
    ]));

    await expect(scheduleDailyJobs()).resolves.toBe(5);

    expect(createdWorkflowJobs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "brain.daily-digest",
      }),
    ]));

  });

  it("reads digest settings and members in batched queries, not per workspace", async () => {
    await scheduleDailyJobs();

    expect(prismaMock.workspace.findMany).toHaveBeenCalledWith({
      where: {
        featureFlags: { none: { flag: "operator_import_inactive", enabled: true } },
      },
      select: { id: true },
    });
    expect(getWorkspaceDigestSettingsMock).toHaveBeenCalledTimes(1);
    expect(getWorkspaceDigestSettingsMock).toHaveBeenCalledWith(["ws-1", "ws-2"]);
    expect(prismaMock.member.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.member.findMany).toHaveBeenCalledWith({
      where: { workspaceId: { in: ["ws-1", "ws-2"] }, isActive: true },
      select: {
        workspaceId: true,
        kind: true,
        newspaperCadence: true,
        user: {
          select: {
            email: true,
            displayName: true,
          },
        },
      },
    });
  });
});
