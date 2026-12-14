import { afterEach, describe, expect, it, vi } from "vitest";
import { runtimeDependencies as forward } from "./managed-azure-release-transaction.mjs";
import { runtimeDependencies as recovery } from "./managed-azure-release-recovery.mjs";

const env = { CONTROL_PLANE_URL: "https://ops.example", CONTROL_PLANE_AGENT_API_KEY: "fixture" };
const deploymentId = "123e4567-e89b-42d3-a456-426614174000";
const workspaceId = "123e4567-e89b-42d3-a456-426614174001";
const operationId = "123e4567-e89b-42d3-a456-426614174002";
const expectedGitSha = "a".repeat(40);
const reason = "Verify the approved build and authenticated worker receipt.";
const binding = { status: "READY", effects: 0, workspaceId };
const started = { status: "COMPLETED", workspaceId };
const job = { workspaceId, operationId, expectedGitSha, webGitSha: expectedGitSha,
  jobId: "123e4567-e89b-42d3-a456-426614174003", nonce: "123e4567-e89b-42d3-a456-426614174004" };
const receipt = { ...job, schemaVersion: 1, workerGitSha: expectedGitSha,
  workerId: "worker", completedAt: "2026-07-01T12:00:00.000Z" };
const accepted = { ...job, status: "COMPLETED", attempts: 1, accepted: true, receipt };
const retryNonce = "123e4567-e89b-42d3-a456-426614174005";
const retried = { ...accepted, attempts: 2, nonce: retryNonce, receipt: { ...receipt, nonce: retryNonce } };
const failed = { ...job, status: "FAILED", attempts: 1, accepted: false, receipt: null };
const timeout = () => Response.json({ error: { code: "REMOTE_SUPPORT_TIMEOUT" } }, { status: 504 });

function arrange(factory, ...replies) {
  const events = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    const { name, arguments: args } = JSON.parse(init.body).params;
    events.push({ name, args });
    if (!replies.length) throw new Error("Unexpected call");
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(reply) }] } });
  });
  const deps = factory(env);
  const run = (onProgress = async () => events.push("heartbeat")) => deps.acceptanceProbe({
    deploymentId, workspaceId, operationId, reason, release: { gitSha: expectedGitSha }, onProgress,
  });
  return { events, run };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each([["forward", forward], ["recovery", recovery]])("%s release diagnostic", (_, factory) => {
  it.each(["runner", "connector"])("reconciles a %s timeout with one dispatch and a matching receipt", async source => {
    const deadline = vi.spyOn(AbortSignal, "timeout");
    const { events, run } = arrange(factory,
      source === "runner" ? new DOMException("deadline", "TimeoutError") : timeout(), binding, accepted);
    await expect(run()).resolves.toEqual(accepted);
    expect(deadline.mock.calls.map(([ms]) => ms)).toEqual([45_000, 20_000, 20_000]);
    expect(events).toEqual([
      "heartbeat", { name: "dispatch_managed_release_diagnostic", args: { deploymentId, operationId, expectedGitSha, reason } },
      "heartbeat", { name: "read_managed_release_auth", args: { deploymentId, mode: "preflight" } },
      "heartbeat", { name: "read_managed_release_auth", args: { deploymentId, operationId, expectedGitSha, mode: "status" } },
    ]);
  });

  it("waits for a delayed receipt without replaying the timed-out dispatch", async () => {
    vi.useFakeTimers();
    const { run, events } = arrange(factory, timeout(), binding, { ...failed, status: "RUNNING" }, accepted);
    const result = run();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toEqual(accepted);
    expect(events.filter(e => e.name === "dispatch_managed_release_diagnostic")).toHaveLength(1);
  });

  it.each([
    ["workspace", { ...binding, workspaceId: deploymentId }, accepted],
    ["auth", { ...binding, effects: 1 }, accepted],
    ["operation", binding, { ...accepted, operationId: deploymentId }],
    ["web", binding, { ...accepted, webGitSha: "b".repeat(40) }],
    ["worker", binding, { ...accepted, receipt: { ...receipt, workerGitSha: "b".repeat(40) } }],
    ["receipt", binding, { ...accepted, receipt: null }],
    ["job", binding, { ...accepted, jobId: deploymentId }],
    ["nonce", binding, { ...accepted, nonce: deploymentId }],
    ["receipt workspace", binding, { ...accepted, receipt: { ...receipt, workspaceId: deploymentId } }],
    ["request SHA", binding, { ...accepted, expectedGitSha: "b".repeat(40) }],
    ["failed job", binding, failed],
    ["missing job", binding, Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 })],
  ])("throws on unproven %s after timeout, preventing automatic compensation", async (_case, auth, status) => {
    const { run, events } = arrange(factory, timeout(), auth, status);
    await expect(run()).rejects.toThrow(/^MANAGED_RELEASE_/);
    expect(events.filter(e => e.name === "dispatch_managed_release_diagnostic")).toHaveLength(1);
  });

  it.each([[403, "FORBIDDEN"], [409, "CONFLICT"], [504, "REMOTE_SUPPORT_ERROR"], [403, "REMOTE_SUPPORT_TIMEOUT"]])(
    "does not reconcile explicit rejection %i %s", async (status, code) => {
      const { run, events } = arrange(factory, Response.json({ error: { code } }, { status }), binding, accepted);
      await expect(run()).rejects.toThrow(/CONTROL_PLANE_REJECTED/);
      expect(events).toHaveLength(2);
    });

  it("stops before dispatch if the lease heartbeat fails", async () => {
    const { run, events } = arrange(factory, started, accepted);
    await expect(run(async () => { throw new Error("lease lost"); })).rejects.toThrow("lease lost");
    expect(events).toEqual([]);
  });

  it("allows exactly one retry for a confirmed failure and reconciles its timeout", async () => {
    const { run, events } = arrange(factory, started, failed, timeout(), binding, retried);
    await expect(run()).resolves.toEqual(retried);
    expect(events.filter(e => e.name === "dispatch_managed_release_diagnostic").map(e => e.args.retryAttempt)).toEqual([undefined, 1]);
  });

  it("checks a confirmed retry even after a failure on the final poll", async () => {
    vi.useFakeTimers();
    const running = { ...failed, status: "RUNNING" };
    const { run } = arrange(factory, started, ...Array(29).fill(running), failed, started, retried);
    const result = run();
    await vi.advanceTimersByTimeAsync(290_000);
    await expect(result).resolves.toEqual(retried);
  });

  it("retains the fence when no terminal receipt arrives", async () => {
    vi.useFakeTimers();
    const { run } = arrange(factory, timeout(), binding, ...Array(30).fill({ ...failed, status: "PENDING" }));
    const result = expect(run()).rejects.toThrow(/DIAGNOSTIC_UNPROVEN/);
    await vi.advanceTimersByTimeAsync(300_000);
    await result;
  });

  it("rejects a stale receipt from the failed attempt", async () => {
    const { run } = arrange(factory, started, failed, started, accepted);
    await expect(run()).rejects.toThrow(/DIAGNOSTIC_UNPROVEN/);
  });

  it("does not swallow a rejected retry", async () => {
    const { run } = arrange(factory, started, failed, Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 }), accepted);
    await expect(run()).rejects.toThrow(/CONTROL_PLANE_REJECTED/);
  });
});
