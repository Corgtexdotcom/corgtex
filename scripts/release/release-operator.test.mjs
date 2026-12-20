import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { expect, it, vi } from "vitest";
import { isReleaseOperator, isWorkflowOperator } from "./release-operator.mjs";

const admin = { login: "release-admin", id: 71 };

it("checks the current repository permission and immutable GitHub actor ID", async () => {
  const read = vi.fn(async () => ({ permission: "admin", user: admin }));
  expect(await isWorkflowOperator({ GITHUB_ACTOR: admin.login, GITHUB_ACTOR_ID: "71" }, read)).toBe(true);
  expect(read).toHaveBeenCalledWith("collaborators/release-admin/permission");
  for (const data of [null, {}, { permission: "admin" }, { role_name: "admin", user: admin, permission: "maintain" },
    { permission: "admin", user: { ...admin, id: 88 } }, { permission: "admin", user: { ...admin, login: "someone" } }]) {
    expect(await isReleaseOperator(admin, () => data)).toBe(false);
  }
  await expect(isReleaseOperator(admin, async () => { throw Error("unavailable"); })).rejects.toThrow("unavailable");
});

it("accepts GitHub enterprise managed usernames after the same admin lookup", async () => {
  const user = { login: "release_ent", id: 83 };
  const read = vi.fn(() => ({ permission: "admin", user }));
  expect(await isReleaseOperator(user, read)).toBe(true);
  expect(read).toHaveBeenCalledWith("collaborators/release_ent/permission");
});

it("requires valid actor metadata before requesting a permission and preserves named operators", async () => {
  const read = vi.fn();
  for (const actor of [undefined, {}, { login: admin.login }, { ...admin, id: 0 }, { ...admin, login: "../invalid" }]) {
    expect(await isReleaseOperator(actor, read)).toBe(false);
  }
  for (const login of ["puncar-dev", "beepto-codex", "Corgtex-builder"]) {
    expect(await isReleaseOperator({ login }, read)).toBe(true);
  }
  expect(read).not.toHaveBeenCalled();
});

it("checks protected main and the operator before dedicated publishing or any readiness credentials", () => {
  const jobs = name => parse(readFileSync(".github/workflows/" + name + ".yml", "utf8")).jobs;
  const hosting = jobs("hosting-images");
  expect(hosting.publish.needs).toBe("operator");
  expect(hosting.publish.if).toContain("!inputs.dedicated || needs.operator.result == 'success'");
  expect(hosting.operator.permissions).toEqual({ contents: "read", actions: "read" });
  for (const job of [hosting.operator, jobs("release-readiness").source]) {
    expect(job.environment).toBeUndefined();
    for (const condition of ["github.ref_protected", "github.ref == 'refs/heads/main'", "github.run_attempt == '1'"]) {
      expect(job.if).toContain(condition);
    }
    expect(job.steps.at(-1)).toMatchObject({ run: "node scripts/release/release-operator.mjs",
      env: { GITHUB_TOKEN: "${{ github.token }}" } });
  }
});

it("restricts the Actions identity to dedicated CI builds and recorded releases on main", async () => {
  const repo = "Corgtexdotcom/corgtex";
  const sha = "a".repeat(40);
  const bot = "github-actions[bot]";
  const workflow = name => repo + "/.github/workflows/" + name + ".yml@refs/heads/main";
  const app = { GITHUB_ACTOR: bot, GITHUB_ACTOR_ID: "41898282", GITHUB_TRIGGERING_ACTOR: bot,
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_WORKFLOW_REF: workflow("guided-release"),
    GITHUB_JOB: "execute", GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REF_PROTECTED: "true", GITHUB_REF: "refs/heads/main", AUTO_REQUEST_ID: "auto-31-42-" + sha,
    AUTO_OPERATION: "release", AUTO_RECORD_ACCEPTANCE: "true", AUTO_CREDENTIAL_SOURCE: "dedicated" };
  const common = { head_branch: "main", head_repository: { full_name: repo }, head_sha: sha };
  const read = (target, head = sha) => path => {
    if (path === "git/ref/heads/main") return { object: { sha: head } };
    if (path === "actions/runs/42") return { ...common, id: 42, event: "workflow_run", run_attempt: 1,
      path: ".github/workflows/auto-release.yml", display_title: "Release main after CI #31", status: "in_progress" };
    if (path === "actions/runs/42/attempts/1/jobs?per_page=100") return { jobs: [{ name: "Release " + target, status: "in_progress" }] };
    if (path.startsWith("actions/workflows/ci.yml/")) return { workflow_runs: [{ ...common, id: 31, path: ".github/workflows/ci.yml",
      event: "push", conclusion: "success", status: "completed" }] };
    if (path === "actions/runs/31/jobs?per_page=100") return { jobs: ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test",
      "Build application and site", "Verify database fixtures and schema", ...[1, 2, 3, 4, 5].map(n => "Unit & Integration Tests (" + n + "/5)")]
      .map(name => ({ name, conclusion: "success" })) };
    throw new Error("Unexpected route");
  };
  const build = { ...app, GITHUB_WORKFLOW_REF: workflow("hosting-images"), AUTO_DEDICATED: "true" };
  expect(await isWorkflowOperator(build, read("site"))).toBe(true);
  expect(await isWorkflowOperator({ ...build, AUTO_DEDICATED: "false" }, read("site"))).toBe(false);
  expect(await isWorkflowOperator(app, read("app"))).toBe(true);
  for (const change of [{ AUTO_OPERATION: "preview" }, { AUTO_RECORD_ACCEPTANCE: "false" },
    { AUTO_CREDENTIAL_SOURCE: "fleet" }, { GITHUB_ACTOR_ID: "71" }, { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_WORKFLOW_REF: workflow("release-readiness") }, { AUTO_REQUEST_ID: "123" }]) {
    expect(await isWorkflowOperator({ ...app, ...change }, read("app"))).toBe(false);
  }
  const moved = read("app", "b".repeat(40));
  expect(await isWorkflowOperator(app, moved)).toBe(false);
  expect(await isWorkflowOperator({ ...app, GITHUB_JOB: "record" }, moved)).toBe(true);
});
