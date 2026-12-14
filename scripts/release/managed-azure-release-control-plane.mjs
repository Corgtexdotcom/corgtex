const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DISPATCH = "dispatch_managed_release_diagnostic";
const READ_AUTH = "read_managed_release_auth";

// Ops checks the connection and calls the runtime sequentially (10s each),
// with an audited write in between. Only dispatch needs the longer deadline.
const DISPATCH_TIMEOUT_MS = 45_000;
const DISPATCH_TIMED_OUT = Symbol("dispatch timed out");

export function createManagedAzureReleaseControlPlane({ env, fail, opsRejection, recovery = false }) {
  const prefix = recovery ? "MANAGED_RELEASE_RECOVERY" : "MANAGED_RELEASE";
  const requestId = recovery ? "managed-release-recovery" : "managed-release";

  async function callControlPlane(name, args) {
    const token = env.CONTROL_PLANE_AGENT_API_KEY?.trim();
    const base = env.CONTROL_PLANE_URL?.trim().replace(/\/$/, "");
    if (!token || !base) fail(`${prefix}_CONTROL_PLANE_UNAVAILABLE`);
    const dispatch = name === DISPATCH;
    const signal = AbortSignal.timeout(dispatch ? DISPATCH_TIMEOUT_MS : 20_000);
    let response, text;
    try {
      response = await fetch(`${base}/api/control-plane/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer cp-${token}`, "content-type": "application/json" },
        redirect: "error", signal,
        body: JSON.stringify({ jsonrpc: "2.0", id: `${requestId}-${Date.now()}`, method: "tools/call", params: { name, arguments: args } }),
      });
      text = await response.text();
    } catch (error) {
      if (dispatch && (!response || response.ok) && (error?.name === "TimeoutError"
        || (error?.name === "AbortError" && signal.reason?.name === "TimeoutError"))) return DISPATCH_TIMED_OUT;
      throw error;
    }
    if (Buffer.byteLength(text, "utf8") > 192_000) fail(`${prefix}_CONTROL_PLANE_INVALID`);
    let body; try { body = JSON.parse(text); } catch { fail(`${prefix}_CONTROL_PLANE_INVALID`); }
    if (dispatch && response.status === 504 && body?.error?.code === "REMOTE_SUPPORT_TIMEOUT") return DISPATCH_TIMED_OUT;
    if (recovery && response.status === 409 && body?.error?.code === "MANAGED_RELEASE_FORWARD_NOT_ALLOWED") fail("MANAGED_RELEASE_FORWARD_NOT_ALLOWED");
    if (!response.ok || body?.error || body?.result?.isError) {
      if (opsRejection) throw opsRejection(name, args, response.status, body?.error?.code);
      fail(`${prefix}_CONTROL_PLANE_REJECTED`);
    }
    const payload = body?.result?.content?.find((item) => item?.type === "text")?.text;
    if (typeof payload !== "string") fail(`${prefix}_CONTROL_PLANE_INVALID`);
    try { return JSON.parse(payload); } catch { fail(`${prefix}_CONTROL_PLANE_INVALID`); }
  }

  async function authPreflight({ deploymentId }) {
    const result = await callControlPlane(READ_AUTH, { deploymentId, mode: "preflight" });
    if (result?.status !== "READY" || result.effects !== 0 || !UUID.test(result.workspaceId)) {
      fail(recovery ? "MANAGED_RELEASE_RECOVERY_AUTH_FAILED" : "MANAGED_RELEASE_AUTH_PREFLIGHT_FAILED");
    }
    return { ok: true, workspaceId: result.workspaceId };
  }

  async function acceptanceProbe({ deploymentId, workspaceId, operationId, release, reason, onProgress }) {
    const expectedGitSha = release.gitSha;
    const identity = { deploymentId, operationId, expectedGitSha };
    const uncertain = () => fail(`${prefix}_DIAGNOSTIC_UNPROVEN`);
    if (!UUID.test(workspaceId)) uncertain();
    let timedOut = false;

    async function dispatch(retry = false) {
      await onProgress();
      const start = await callControlPlane(DISPATCH, { ...identity, reason, ...(retry ? { retryAttempt: 1 } : {}) });
      if (start === DISPATCH_TIMED_OUT) {
        // The write may have committed. Recheck the original binding and only
        // read from here. A negative result could otherwise trigger compensation.
        timedOut = true;
        await onProgress();
        if ((await authPreflight({ deploymentId })).workspaceId !== workspaceId) uncertain();
      } else if (start?.status !== "COMPLETED" || start.workspaceId !== workspaceId) {
        uncertain();
      }
    }

    await dispatch();
    // A confirmed retry rotates the nonce on the same durable job. Give it
    // its own bounded poll window even if the first attempt failed late.
    let jobId, nonce, failedNonce;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await onProgress();
      const value = await callControlPlane(READ_AUTH, { ...identity, mode: "status" });
      if (value?.workspaceId !== workspaceId || value.operationId !== operationId
        || value.expectedGitSha !== expectedGitSha || value.webGitSha !== expectedGitSha
        || !UUID.test(value.jobId) || !UUID.test(value.nonce)) uncertain();
      jobId ??= value.jobId;
      nonce ??= value.nonce;
      if (jobId !== value.jobId || nonce !== value.nonce || nonce === failedNonce) uncertain();
      if (value.accepted === true) {
        const receipt = value.receipt;
        if (value.status !== "COMPLETED"
          || receipt?.schemaVersion !== 1 || receipt.jobId !== value.jobId || receipt.nonce !== value.nonce
          || receipt.workspaceId !== workspaceId || receipt.operationId !== operationId
          || receipt.expectedGitSha !== expectedGitSha || receipt.webGitSha !== expectedGitSha
          || receipt.workerGitSha !== expectedGitSha) uncertain();
        return value;
      }
      if (value.accepted !== false) uncertain();
      if (value.status === "FAILED" && value.attempts === 1 && !failedNonce && !timedOut) {
        failedNonce = nonce;
        nonce = undefined;
        await dispatch(true);
        attempt = -1;
        continue;
      }
      if (["FAILED", "COMPLETED", "CANCELLED"].includes(value.status)) {
        if (timedOut) uncertain();
        return { accepted: false };
      }
      if (!["PENDING", "RUNNING"].includes(value.status)) uncertain();
      if (attempt < 29) await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    uncertain();
  }

  return { callControlPlane, authPreflight, acceptanceProbe };
}
