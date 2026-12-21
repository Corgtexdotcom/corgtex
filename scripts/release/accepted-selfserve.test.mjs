import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it, vi } from "vitest";
import { retained } from "./retained-selfserve.mjs";
import { recordSelfserve } from "./accepted-selfserve.mjs";
import { SELFSERVE_RELEASE_HOST_ID } from "./managed-azure-selfserve-profile.mjs";

const repo = "Corgtexdotcom/corgtex";
const accepted = "SELFSERVE_VALIDATION_ACCEPTED_SHA";
const web = "SELFSERVE_ISOLATED_WEB_IMAGE";
const prefix = "ghcr.io/corgtexdotcom/corgtex/web@";
const candidate = "a".repeat(40);
const plan = "f".repeat(64);
const env = {
  GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: "puncar-dev",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/guided-release.yml@refs/heads/main",
  GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: candidate, RELEASE_INPUT_RELEASE_SHA: candidate, RELEASE_INPUT_REASON: "Verify delivery",
  RELEASE_INPUT_DEPLOYMENT_ID: SELFSERVE_RELEASE_HOST_ID, RELEASE_INPUT_WORKLOAD_CLASS: "ACTIVE_CLIENT_PRIMARY",
  CREDENTIAL_SOURCE: "dedicated", OPERATION: "release", RECORD_ACCEPTANCE: "true", RECORD_TOKEN: "synthetic",
  BASELINE: "b".repeat(40), BASELINE_DIGEST: "sha256:" + "c".repeat(64), WEB_DIGEST: "sha256:" + "d".repeat(64),
  APPROVAL: "success", EXECUTE: "success", VALIDATION: "success", SMOKE: "true", FOCUS: "true", OBSERVED: "true",
  VERIFIED_SHA: candidate, APPROVED_PLAN: plan, EXECUTED_PLAN: plan,
};
const baseline = { [accepted]: env.BASELINE, [web]: prefix + env.BASELINE_DIGEST };
const updated = { [accepted]: candidate, [web]: prefix + env.WEB_DIGEST };

function fixture(intercept = () => null, initial = baseline, expected = updated) {
  const variables = { ...initial };
  const health = vi.fn(async () => ({ ok: true }));
  const calls = [];
  const fetchImpl = async (url, options) => {
    const name = url.split("/").at(-1);
    expect([accepted, web]).toContain(name);
    expect(url).toBe(`https://api.github.com/repos/${repo}/actions/variables/${name}`);
    expect(options.redirect).toBe("error");
    expect(options.headers.Authorization).toBe("Bearer " + env.RECORD_TOKEN);
    calls.push([options.method, name]);
    const response = intercept(options.method, name, variables);
    if (response) return response;
    if (options.method === "GET") return Response.json({ name, value: variables[name] });
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body)).toEqual({ name, value: expected[name] });
    variables[name] = expected[name];
    return new Response(null, { status: 204 });
  };
  const run = (mode, changes) => recordSelfserve(mode, { ...env, ...changes }, { fetchImpl, health });
  return { run, health, calls, variables };
}

describe("Selfserve acceptance pair", () => {
  const readPair = [["GET", accepted], ["GET", web]];

  it("records the reviewed running build independently of the newer verifier and refuses missing approval or a substituted SHA", async () => {
    const before = { [accepted]: retained.baseline, [web]: prefix + retained.baselineWeb };
    const after = { [accepted]: retained.sha, [web]: prefix + retained.web };
    const { run, health, variables, calls } = fixture(undefined, before, after);
    const settings = { OPERATION: "reconcile", AUTO_OPERATION: "reconcile", AUTO_RECORD_ACCEPTANCE: "true",
      AUTO_CREDENTIAL_SOURCE: "dedicated", VERIFIED_SHA: retained.sha };
    for (const invalid of [{ VERIFIED_SHA: candidate }, { APPROVAL: "skipped" }, { AUTO_OPERATION: "release" },
      { FOCUS: "false" }, { EXECUTED_PLAN: "" }]) {
      await expect(run("record", { ...settings, ...invalid })).rejects.toThrow(/ACCEPTANCE_RECORD/);
    }
    expect(calls).toEqual([]);
    await run("check", settings);
    expect(calls).toEqual(readPair);
    await run("record", settings);
    expect(health).toHaveBeenCalledExactlyOnceWith({ acceptedSha: retained.sha });
    expect(variables).toEqual(after);
    expect(calls).toEqual([...readPair, ...readPair, ["PATCH", web], ...readPair, ["PATCH", accepted], ...readPair]);
  });

  it("checks both existing pins before approval without health calls or writes", async () => {
    const { run, health, calls } = fixture();
    await run("check", { APPROVAL: "", EXECUTE: "", VALIDATION: "", FOCUS: "", OBSERVED: "" });
    expect(health).not.toHaveBeenCalled();
    expect(calls).toEqual(readPair);
  });

  it("checks candidate health, writes the image first and verifies both pins after each update", async () => {
    const { run, health, calls, variables } = fixture();
    await run("record");
    expect(health).toHaveBeenCalledExactlyOnceWith({ acceptedSha: candidate });
    expect(calls).toEqual([...readPair, ["PATCH", web], ...readPair, ["PATCH", accepted], ...readPair]);
    expect(variables).toEqual(updated);
  });

  it("revalidates an already-current pair without writing it again", async () => {
    const { run, calls, variables } = fixture();
    Object.assign(variables, updated);
    await run("record", { BASELINE: candidate, BASELINE_DIGEST: env.WEB_DIGEST });
    expect(calls).toEqual(readPair);
  });

  it("rejects an untrusted run, missing token, invalid pair or incomplete evidence before any requests", async () => {
    const { run, calls, health } = fixture();
    for (const change of [
      { GITHUB_REF: "refs/heads/feature" }, { GITHUB_RUN_ATTEMPT: "2" }, { RECORD_TOKEN: " " },
      { OPERATION: "preview" }, { CREDENTIAL_SOURCE: "fleet" }, { RECORD_ACCEPTANCE: "false" },
      { BASELINE: candidate }, { WEB_DIGEST: "latest" }, { BASELINE_DIGEST: "" },
      { APPROVAL: "skipped" }, { EXECUTE: "failure" }, { VALIDATION: "cancelled" }, { VERIFIED_SHA: env.BASELINE },
      { SMOKE: "false" }, { OBSERVED: "" }, { APPROVED_PLAN: "", EXECUTED_PLAN: "" }, { EXECUTED_PLAN: "0".repeat(64) },
    ]) await expect(run("record", change)).rejects.toThrow();
    expect(calls).toEqual([]);
    expect(health).not.toHaveBeenCalled();
  });

  it.each(["false", "", undefined])("refuses to record without explicit Focus success (%s)", async FOCUS => {
    const { run, health, calls } = fixture();
    await expect(run("record", { FOCUS })).rejects.toThrow("ACCEPTANCE_RECORD_UNVERIFIED");
    expect(health).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("stops before GitHub on a fresh health mismatch", async () => {
    const { run, health, calls } = fixture();
    health.mockResolvedValueOnce({ ok: false });
    await expect(run("record")).rejects.toThrow("ACCEPTANCE_RECORD_HEALTH_DRIFT");
    expect(calls).toEqual([]);
  });

  it.each([accepted, web])("rejects drift of %s even after the first check", async name => {
    const { run, calls, variables } = fixture();
    await run("check");
    variables[name] = updated[name];
    await expect(run("record")).rejects.toThrow("ACCEPTANCE_RECORD_DRIFT");
    expect(calls.every(([method]) => method === "GET")).toBe(true);
  });

  it("keeps the previous SHA if the image write is acknowledged but fails readback", async () => {
    const { run, calls, variables } = fixture(method => method === "PATCH" && new Response(null, { status: 204 }));
    await expect(run("record")).rejects.toThrow("ACCEPTANCE_RECORD_DRIFT");
    expect(calls).toEqual([...readPair, ["PATCH", web], ...readPair]);
    expect(variables).toEqual(baseline);
  });

  it("rejects a mismatched variable name and never writes over it", async () => {
    const { run, calls } = fixture(() => Response.json({ name: "OTHER", value: env.BASELINE }));
    await expect(run("check")).rejects.toThrow("ACCEPTANCE_RECORD_WRONG_VARIABLE");
    expect(calls).toEqual([["GET", accepted]]);
  });

  it("requires the image to still match when reading back the new accepted SHA", async () => {
    const { run, calls } = fixture((method, name, variables) => {
      if (method === "GET" && name === web && variables[accepted] === candidate) {
        return Response.json({ name, value: baseline[web] });
      }
    });
    await expect(run("record")).rejects.toThrow("ACCEPTANCE_RECORD_DRIFT");
    expect(calls).toEqual([...readPair, ["PATCH", web], ...readPair, ["PATCH", accepted], ...readPair]);
  });

  it.each([
    ["GET", accepted, 401, baseline], ["PATCH", web, 403, baseline],
    ["PATCH", accepted, 403, { ...baseline, [web]: updated[web] }],
  ])("fails closed on denied %s of %s", async (method, name, status, expected) => {
    const { run, calls, variables } = fixture((m, n) => m === method && n === name && new Response("private", { status }));
    await expect(run("record")).rejects.toThrow(/^ACCEPTANCE_RECORD_(READ|WRITE)_FAILED$/);
    expect(calls.at(-1)).toEqual([method, name]);
    expect(variables).toEqual(expected);
    if (method === "PATCH" && name === accepted) await expect(run("check")).rejects.toThrow("ACCEPTANCE_RECORD_DRIFT");
  });
});

describe("guided acceptance workflow", () => {
  const workflow = parse(readFileSync(".github/workflows/guided-release.yml", "utf8"));
  const { jobs } = workflow;
  const check = jobs["record-check"];

  it("opts in explicitly and isolates the token to baseline and acceptance steps in each path", () => {
    expect(workflow.on.workflow_dispatch.inputs.record_acceptance).toMatchObject({ type: "boolean", default: false });
    expect(check.if).toContain("inputs.record_acceptance");
    expect(jobs.preview.needs).toContain("record-check");
    expect(jobs.preview.if).toContain("!inputs.record_acceptance || needs.record-check.result == 'success'");
    expect(JSON.stringify(workflow).match(/secrets\.SELFSERVE_RECORD_TOKEN/g)).toHaveLength(4);
    for (const mode of ["check", "record"]) {
      const job = jobs["reconcile-" + mode];
      expect(job.environment).toBe("selfserve-release-record");
      expect(job.steps.at(-1)).toMatchObject({ run: "node scripts/release/accepted-selfserve.mjs " + mode,
        env: { RECORD_TOKEN: "${{ secrets.SELFSERVE_RECORD_TOKEN }}", OPERATION: "${{ inputs.operation }}" } });
    }
    for (const [job, mode] of [[check, "check"], [jobs.record, "record"]]) {
      expect(job.environment).toBe("selfserve-release-record");
      expect(job.steps.at(-1)).toMatchObject({
        run: "node scripts/release/accepted-selfserve.mjs " + mode,
        env: {
          CREDENTIAL_SOURCE: "${{ inputs.credential_source }}", OPERATION: "${{ inputs.operation }}",
          RECORD_TOKEN: "${{ secrets.SELFSERVE_RECORD_TOKEN }}", RECORD_ACCEPTANCE: "${{ inputs.record_acceptance }}",
          BASELINE: "${{ needs.readiness.outputs.baseline_sha }}", BASELINE_DIGEST: "${{ needs.images.outputs.baseline_web_digest }}",
          WEB_DIGEST: "${{ needs.images.outputs.web_digest }}",
        },
      });
    }
  });

  it("uses only successful desktop, mobile and sign-out execution as Focus evidence", () => {
    const validation = parse(readFileSync(".github/workflows/production-validation.yml", "utf8"));
    const live = validation.jobs["selfserve-live"];
    expect(live.steps.find(step => step.id === "focus").run).toBe("node scripts/release/verify-focus.mjs");
    expect(live.outputs.focus_passed).toBe("${{ steps.focus.outcome == 'success' && 'true' || 'false' }}");
    expect(validation.on.workflow_call.outputs.focus_passed.value).toBe("${{ jobs.selfserve-live.outputs.focus_passed }}");
    expect(jobs.record.if).toContain("needs.validation.outputs.focus_passed == 'true'");
    expect(jobs.record.steps.at(-1).env.FOCUS).toBe("${{ needs.validation.outputs.focus_passed }}");
    expect(jobs.result.steps[0].env.FOCUS).toBe("${{ needs.validation.outputs.focus_passed }}");
    expect(jobs.result.steps[0].run).toMatch(/"\$UPDATE_RECORD" == true && "\$FOCUS" != true.*\n.*\n\s*exit 1/);
  });

  it("requires the exact approved plan and validation outputs and fails the run on a missing requested record", () => {
    for (const condition of ["inputs.record_acceptance", "inputs.credential_source == 'dedicated'", "inputs.operation == 'release'",
      "needs.approve.result == 'success'", "needs.execute.result == 'success'", "needs.validation.result == 'success'",
      "needs.validation.outputs.smoke_proof == 'true'", "needs.validation.outputs.observed == 'true'",
      "needs.validation.outputs.expected_git_sha == github.sha"]) expect(jobs.record.if).toContain(condition);
    expect(jobs.record.steps.at(-1).env).toMatchObject({
      APPROVAL: "${{ github.actor == 'github-actions[bot]' && needs.automatic.result || needs.approve.result }}", EXECUTE: "${{ needs.execute.result }}", VALIDATION: "${{ needs.validation.result }}",
      APPROVED_PLAN: "${{ needs.preview.outputs.plan }}", EXECUTED_PLAN: "${{ needs.execute.outputs.plan }}",
      VERIFIED_SHA: "${{ needs.validation.outputs.expected_git_sha }}",
      SMOKE: "${{ needs.validation.outputs.smoke_proof }}", OBSERVED: "${{ needs.validation.outputs.observed }}",
    });
    expect(jobs.result.needs).toContain("record");
    expect(jobs.result.steps[0].env.RECORDED).toBe("${{ needs.record.result }}");
    expect(jobs.result.steps[0].run).toMatch(/"\$UPDATE_RECORD" == true && "\$RECORDED" != success.*\n.*\n\s*exit 1/);
  });
});
