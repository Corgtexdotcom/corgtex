import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetingRecordingStatus } from "@prisma/client";

const { prismaMock, fetchMock, unexpectedSideEffect } = vi.hoisted(() => ({
  prismaMock: {
    workspaceFeatureFlag: { findUnique: vi.fn() },
    workspaceMeetingRecorderConfig: { findUnique: vi.fn() },
    meeting: { findMany: vi.fn(), findFirst: vi.fn() },
    meetingRecording: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
  },
  fetchMock: vi.fn(() => { throw new Error("No provider calls allowed"); }),
  unexpectedSideEffect: vi.fn(() => { throw new Error("No side effects allowed in coverage reads"); }),
}));

vi.mock("./ai-workspaces", () => ({ enterpriseServiceToDb: unexpectedSideEffect }));
vi.mock("./auth", () => ({ requireWorkspaceMembership: unexpectedSideEffect }));
vi.mock("./meetings", () => ({ createScheduledMeeting: unexpectedSideEffect }));
vi.mock("./permalinks", () => ({
  ensureWorkspacePermalink: unexpectedSideEffect,
  workspaceEntityCanonicalPath: unexpectedSideEffect,
}));
vi.mock("./recorder-transcript-input", () => ({
  readRecorderProviderResponse: unexpectedSideEffect,
  bindRecorderTranscriptArtifact: unexpectedSideEffect,
  captureRecorderProviderWire: unexpectedSideEffect,
  reserveRecorderProviderWire: unexpectedSideEffect,
  publishEmptyRecorderTranscript: unexpectedSideEffect,
  prepareRecorderTranscript: unexpectedSideEffect,
  publishRecorderTranscript: unexpectedSideEffect,
  withRecorderTranscriptAttempt: unexpectedSideEffect,
}));

vi.mock("@corgtex/shared", () => ({
  prisma: prismaMock,
  env: {
    RECALL_API_KEY: "synthetic-test-key",
    RECALL_WEBHOOK_SECRET: "synthetic-test-secret",
    MEETING_RECORDER_PUBLIC_BASE_URL: "https://example.invalid",
  },
  encryptSecret: vi.fn(), decryptSecret: vi.fn(), randomOpaqueToken: vi.fn(),
}));

const now = new Date("2026-11-09T08:00:00.000Z");
const start = new Date("2026-11-11T16:00:00.000Z");
const meetingUrl = "https://teams.microsoft.com/meet/12345678901234?p=synthetic-only";

function recording(status: MeetingRecordingStatus = "SCHEDULED", joinAt: Date | null = start) {
  return { status, joinAt, meetingUrl, failureCode: null as string | null };
}

function meeting(overrides: Record<string, unknown> = {}) {
  return {
    id: "synthetic-meeting", seriesId: "synthetic-series",
    recordedAt: start, scheduledEndAt: new Date(start.getTime() + 60 * 60_000),
    meetingUrl, series: { meetingUrl: null },
    recordings: [recording()], ...overrides,
  };
}

async function read(meetings = [meeting()], at = now) {
  prismaMock.meeting.findMany.mockResolvedValue(meetings);
  const { getMeetingRecorderCoverageReadiness } = await import("./meeting-recorders");
  return getMeetingRecorderCoverageReadiness("synthetic-workspace", at);
}

describe("recorder coverage occurrence identity", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    prismaMock.workspaceFeatureFlag.findUnique.mockResolvedValue({ enabled: true });
    prismaMock.workspaceMeetingRecorderConfig.findUnique.mockResolvedValue({
      workspaceId: "synthetic-workspace", enabled: true, autoRecordEnabled: true,
      defaultProvider: "RECALL_AI", fallbackProvider: null,
    });
  });

  afterEach(() => {
    expect(unexpectedSideEffect).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.meetingRecording.create).not.toHaveBeenCalled();
    expect(prismaMock.meetingRecording.update).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it.each(["PENDING", "SCHEDULED", "JOINING", "RECORDING"] as const)(
    "recognizes %s only for the same URL and exact occurrence time", async status => {
      const readiness = await read([meeting({ recordings: [recording(status)] })]);
      expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: true, blockerReasons: ["already_covered"] });
      expect(readiness.counts.eligible).toBe(0);
    },
  );

  it.each([-24 * 60 * 60_000, -60 * 60_000, -1, 1, 60 * 60_000, 24 * 60 * 60_000])(
    "rejects same-URL recorder with a joinAt offset of %i ms", async offset => {
      const readiness = await read([meeting({ recordings: [recording("SCHEDULED", new Date(start.getTime() + offset))] })]);
      expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: false, blockerReasons: ["recorder_coverage_unverified"] });
      expect(readiness.counts.blockers.already_covered).toBe(0);
      expect(readiness.counts.blockers.recorder_coverage_unverified).toBe(1);
      expect(readiness.counts.eligible).toBe(0);
    },
  );

  it.each(["PENDING", "SCHEDULED", "JOINING", "RECORDING", "COMPLETED"] as const)(
    "does not infer a missing joinAt for %s from the meeting's mutable time", async status => {
      const readiness = await read([meeting({ recordings: [recording(status, null)] })]);
      expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: false, blockerReasons: ["recorder_coverage_unverified"] });
    },
  );

  it.each(["PENDING", "SCHEDULED", "JOINING", "RECORDING", "COMPLETED"] as const)(
    "rejects moved same-URL %s recordings", async status => {
      const readiness = await read([meeting({ recordings: [recording(status, new Date("2026-11-10T16:00:00.000Z"))] })]);
      expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: false, blockerReasons: ["recorder_coverage_unverified"] });
    },
  );

  it("does not count a completed recorder as coverage for an upcoming meeting even with matching joinAt", async () => {
    const readiness = await read([meeting({ recordings: [recording("COMPLETED")] })]);
    expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: false, blockerReasons: ["recorder_coverage_unverified"] });
  });

  it("preserves correct coverage when a stale or completed recording also exists", async () => {
    const readiness = await read([meeting({ recordings: [recording("COMPLETED"), recording("SCHEDULED", now), recording()] })]);
    expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: true, blockerReasons: ["already_covered"] });
    expect(readiness.counts.blockers.recorder_coverage_unverified).toBe(0);
  });

  it("uses the series fallback URL and normalizes fragments", async () => {
    const readiness = await read([meeting({ meetingUrl: null, series: { meetingUrl }, recordings: [{ ...recording(), meetingUrl: `${meetingUrl}#fragment` }] })]);
    expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: true, hasSeriesUrl: true });
  });

  it("preserves the existing changed-URL scheduling path", async () => {
    const readiness = await read([meeting({ recordings: [{ ...recording(), meetingUrl: "https://meet.google.com/old-meeting-url" }] })]);
    expect(readiness.meetings[0]).toMatchObject({ hasRecorderCoverage: false, blockerReasons: [] });
    expect(readiness.counts.eligible).toBe(1);
  });

  it.each(["FAILED", "CANCELLED", "SKIPPED"] as const)("does not count %s as coverage", async status => {
    const readiness = await read([meeting({ recordings: [recording(status)] })]);
    expect(readiness.meetings[0].hasRecorderCoverage).toBe(false);
    expect(readiness.meetings[0].blockerReasons).toEqual(status === "FAILED" ? ["provider_scheduling_failed"] : []);
  });

  it.each([-1, 0, 1])("keeps the 10-minute scheduling lead boundary at offset %i ms", async offset => {
    const recordedAt = new Date(now.getTime() + 10 * 60_000 + offset);
    const readiness = await read([meeting({ recordedAt, recordings: [] })]);
    expect(readiness.meetings[0].blockerReasons).toEqual(offset <= 0 ? ["within_lead_window"] : []);
    expect(readiness.counts.eligible).toBe(offset <= 0 ? 0 : 1);
  });

  it("uses the supplied snapshot time and an inclusive now to 30-day query", async () => {
    const at = new Date("2030-01-01T00:00:00.000Z");
    await read([], at);
    expect(prismaMock.meeting.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: "synthetic-workspace", status: "SCHEDULED", archivedAt: null, recordedAt: { gte: at, lte: new Date(at.getTime() + 30 * 24 * 60 * 60_000) } },
      take: 100,
      select: expect.objectContaining({ recordings: expect.objectContaining({ select: expect.objectContaining({ joinAt: true }) }) }),
    }));
  });

  it.each(["SCHEDULED", "COMPLETED"] as const)("handles exact now for %s without widening the read window", async status => {
    const readiness = await read([meeting({ recordedAt: now, recordings: [recording(status, now)] })]);
    expect(readiness.meetings[0]).toMatchObject({
      hasRecorderCoverage: status === "SCHEDULED",
      blockerReasons: ["within_lead_window", status === "SCHEDULED" ? "already_covered" : "recorder_coverage_unverified"],
    });
  });

  it("does not expose raw URLs or join details in the response", async () => {
    const readiness = await read([meeting({ recordings: [recording("SCHEDULED", now)] })]);
    expect(JSON.stringify(readiness)).not.toContain("synthetic-only");
    expect(JSON.stringify(readiness)).not.toContain("12345678901234");
    expect(JSON.stringify(readiness)).not.toContain("joinAt");
  });

  it.each(["SCHEDULED", "COMPLETED"] as const)("does not auto-schedule or reuse an unverified %s recorder", async status => {
    prismaMock.meeting.findMany.mockResolvedValue([meeting({ recordings: [recording(status, now)] })]);
    const { ensureUpcomingScheduledMeetingRecorderCoverage } = await import("./meeting-recorders");
    const result = await ensureUpcomingScheduledMeetingRecorderCoverage("synthetic-workspace", now);
    expect(result).toMatchObject({ scheduled: 0, attemptedMeetingIds: [], providerSchedulingFailed: 0 });
    expect(prismaMock.meeting.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.meetingRecording.findFirst).not.toHaveBeenCalled();
  });
});
