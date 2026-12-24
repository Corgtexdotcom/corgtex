import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveCommitment } from "./actions";

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  requireWorkspaceMembership: vi.fn(),
  enforceDemoGuard: vi.fn(),
  submitCommitment: vi.fn(),
  refresh: vi.fn(),
  AppError: class extends Error {
    constructor(public status: number) {
      super("Internal details");
    }
  },
}));
vi.mock("@/lib/auth", () => ({ requirePageActor: mocks.requirePageActor }));
vi.mock("@/lib/demo-guard", () => ({ enforceDemoGuard: mocks.enforceDemoGuard }));
vi.mock("../../action-utils", () => ({ refresh: mocks.refresh }));
vi.mock("@corgtex/domain", () => ({
  AppError: mocks.AppError,
  requireWorkspaceMembership: mocks.requireWorkspaceMembership,
  submitCommitment: mocks.submitCommitment,
}));

const actor = { kind: "user", user: { id: "user" } };
const fields = { workspaceId: "workspace", requestId: "83ae7e2f-9e1b-466a-b1b0-f787f00ea325" };

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ memberId: "human", ...fields, ...values })) data.set(key, value);
  return data;
}

describe("commitment web requests", () => {
  beforeEach(() => {
    vi.stubEnv("CORGTEX_COMMITMENTS", "1");
    mocks.requirePageActor.mockResolvedValue(actor);
    mocks.requireWorkspaceMembership.mockResolvedValue({ id: "human" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("rejects direct calls while disabled", async () => {
    vi.stubEnv("CORGTEX_COMMITMENTS", "0");
    expect(await saveCommitment(form({}))).toEqual({ status: "unavailable" });
    expect(mocks.requirePageActor).not.toHaveBeenCalled();
    expect(mocks.submitCommitment).not.toHaveBeenCalled();
  });

  it("blocks demo writes before publishing", async () => {
    mocks.enforceDemoGuard.mockRejectedValue(new Error("Read only"));
    await saveCommitment(form({ kind: "ACCEPT", threadId: "thread", expectedVersion: "2" }));
    expect(mocks.enforceDemoGuard).toHaveBeenCalledWith(fields.workspaceId);
    expect(mocks.submitCommitment).not.toHaveBeenCalled();
  });

  it("keeps the observed version and request ID on retry, ignoring attempts to change the owner or title", async () => {
    const data = form({
      kind: "COUNTER", threadId: "thread", expectedVersion: "2", terms: " Friday ",
      ownerMemberId: "other", title: "Unexpected",
    });
    const receipt = { kind: "COUNTER", threadId: "thread", version: 3, title: "Cover shift", actionId: null };
    mocks.submitCommitment.mockRejectedValueOnce(new Error("Interrupted"))
      .mockResolvedValueOnce({ ...receipt, terms: "Friday", actorMemberId: "human" });
    expect(await saveCommitment(data)).toEqual({ status: "failed" });
    expect(mocks.refresh).not.toHaveBeenCalled();
    const result = await saveCommitment(data);
    expect(result.status).toBe("saved");
    if (result.status === "saved") {
      expect(result.requestId).not.toBe(fields.requestId);
      expect(result.receipt).toEqual(receipt);
    }
    const expected = { ...fields, kind: "COUNTER", threadId: "thread", expectedVersion: 2, terms: "Friday" };
    expect(mocks.submitCommitment.mock.calls).toEqual([[actor, expected], [actor, expected]]);
    expect(mocks.refresh).toHaveBeenCalledWith(fields.workspaceId);
  });

  it("does not send a retained offer as a different signed-in member", async () => {
    const data = form({ kind: "OFFER", partnerMemberId: "other", title: "Cover shift", terms: "Friday" });
    mocks.requireWorkspaceMembership.mockResolvedValue({ id: "another" });
    expect(await saveCommitment(data)).toEqual({ status: "unavailable" });
    expect(mocks.submitCommitment).not.toHaveBeenCalled();
  });

  it("returns the agreed action link without returning private terms or actor IDs", async () => {
    const receipt = { kind: "ACCEPT", threadId: "thread", version: 4, title: "Cover shift", actionId: "agreed" };
    mocks.submitCommitment.mockResolvedValue({ ...receipt, terms: "Friday", actorMemberId: "human" });
    const data = form({ kind: "ACCEPT", threadId: "thread", expectedVersion: "3" });
    expect(await saveCommitment(data)).toEqual({ status: "saved", requestId: expect.any(String), receipt });
  });

  it("requires a fresh review on conflict and keeps internal details private", async () => {
    mocks.submitCommitment.mockRejectedValue(new mocks.AppError(409));
    const data = form({ kind: "ACCEPT", threadId: "thread", expectedVersion: "2" });
    expect(await saveCommitment(data)).toEqual({ status: "conflict" });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it.each(["", "  ", "x".repeat(2001)])("rejects invalid terms", async terms => {
    const data = form({ kind: "OFFER", partnerMemberId: "other", title: "Cover shift", terms });
    expect(await saveCommitment(data)).toEqual({ status: "invalid" });
    expect(mocks.submitCommitment).not.toHaveBeenCalled();
  });
});
