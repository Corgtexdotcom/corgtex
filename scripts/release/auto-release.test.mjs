import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { expect, it, vi } from "vitest";
import { appChanged, releaseAfterCI } from "./auto-release.mjs";

const repo = "Corgtexdotcom/corgtex";
const head = "a".repeat(40);
const base = "b".repeat(40);
const env = {
  GITHUB_EVENT_NAME: "workflow_run", GITHUB_REPOSITORY: repo, GITHUB_REF_PROTECTED: "true", GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/auto-release.yml@refs/heads/main", GITHUB_RUN_ID: "55",
  GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: head, SELFSERVE_VALIDATION_ACCEPTED_SHA: base,
};
const ci = { id: 25, event: "push", status: "completed", conclusion: "success", head_sha: head, head_branch: "main",
  head_repository: { full_name: repo }, path: ".github/workflows/ci.yml", run_attempt: 2 };
const required = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
  "Verify database fixtures and schema", ...[1, 2, 3, 4, 5].map(i => "Unit & Integration Tests (" + i + "/5)")];
const bot = { login: "github-actions[bot]", id: 41898282 };
const workflow = file => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8"));

it("limits automatic deployment to protected main pushes and keeps the two targets independent", () => {
  const jobs = workflow("ci").jobs;
  expect(jobs.scope.outputs.route).toBe("${{ github.event_name == 'push' && 'full' || steps.select.outputs.route }}");
  expect(jobs.docs.if).toContain("needs.scope.outputs.pages == 'true'");
  const w = workflow("auto-release");
  expect(w.on).toEqual({ workflow_run: { workflows: [workflow("ci").name], types: ["completed"], branches: ["main"] } });
  expect(w.permissions).toEqual({ contents: "read", actions: "write" });
  expect(w["run-name"]).toBe("Release main after CI #${{ github.event.workflow_run.id }}");
  const j = w.jobs.release;
  expect(j.name).toBe("Release ${{ matrix.target }}");
  expect(j.strategy).toEqual({ "fail-fast": false, matrix: { target: ["app", "site"] } });
  expect(j.concurrency).toEqual({ group: "auto-release-${{ matrix.target }}", "cancel-in-progress": false });
  expect(j["timeout-minutes"]).toBeLessThan(360);
  for (const guard of ["vars.AUTO_RELEASE_PAUSED != 'true'", "github.ref_protected", "github.run_attempt == '1'",
    "github.repository == 'Corgtexdotcom/corgtex'", "github.ref == 'refs/heads/main'", "workflow_run.event == 'push'",
    "workflow_run.conclusion == 'success'", "workflow_run.path == '.github/workflows/ci.yml'",
    "workflow_run.head_repository.full_name == github.repository", "github.sha == github.event.workflow_run.head_sha"]) {
    expect(j.if).toContain(guard);
  }
  expect(j.steps[0].with).toEqual({ ref: "${{ github.sha }}", "fetch-depth": 0, "persist-credentials": false });
  expect(JSON.stringify(w)).not.toContain("secrets.");
});

it("includes earlier unreleased changes from the last accepted ancestor and never hides a cross-tree rename", () => {
  const run = vi.fn(() => "apps/site/src/page.tsx\0.github/workflows/unit.yml\0scripts/release/auto-release.mjs\0docs/intro.mdx\0");
  expect(appChanged(base, head, run)).toBe(false);
  expect(run.mock.calls).toEqual([["merge-base", "--is-ancestor", base, head],
    ["diff", "--name-only", "-z", "--no-renames", base + "..." + head, "--"]]);
  for (const file of ["apps/site/package.json", "prisma/schema.prisma", "apps/worker/main.ts", "package-lock.json", "unexpected"]) {
    expect(appChanged(base, head, () => "apps/site/docs.ts\0" + file + "\0")).toBe(true);
  }
  expect(() => appChanged("", head, run)).toThrow(/accepted/);
  expect(() => appChanged(base, head, () => { throw Error("unrelated"); })).toThrow("unrelated");
});

function setup(opts = {}) {
  const posted = [], log = vi.fn(), wait = vi.fn();
  let child, file, poll, clock = 0;
  const run = command => command === "rev-parse" ? head : opts.paths ?? "apps/web/app/page.tsx\0";
  function api(path, body) {
    if (path === "branches/main") return {
      protected: true, commit: { sha: opts.move && posted.length ? base : head, commit: { verification: { verified: !opts.unsigned } } },
    };
    if (path.startsWith("actions/workflows/ci.yml/runs?")) return {
      workflow_runs: [{ ...ci, id: 78, event: "workflow_dispatch", status: "in_progress" }, { ...ci, ...opts.evidence }],
    };
    if (path === "actions/runs/25/jobs?per_page=100") {
      const jobs = required.map(name => ({ name, conclusion: opts.docs ? "skipped" : "success" }));
      if (opts.docs) jobs.push({ name: "Docs Validation", conclusion: "success" }, { name: "Select application checks", conclusion: "success" });
      if (opts.incomplete) jobs.pop();
      return { jobs };
    }
    if (path.includes("/runs?branch=")) {
      if (child && path.includes("/" + file + ".yml/")) {
        return { workflow_runs: opts.ambiguous ? [child, child] : opts.lost ? [] : [child] };
      }
      return { workflow_runs: opts.prior ?? [] };
    }
    if (path.endsWith("/dispatches")) {
      file = path.split("/").at(-2).slice(0, -4);
      expect(body.ref).toBe("main");
      const w = workflow(file);
      expect(w["run-name"]).toMatch(/ #\$\{\{ inputs.request_id \}\}$/);
      for (const input in body.inputs) expect(Object.hasOwn(w.on.workflow_dispatch.inputs, input)).toBe(true);
      posted.push([file, body.inputs]);
      poll = 0;
      child = { id: 100 + posted.length, head_repository: ci.head_repository, head_branch: "main", head_sha: head,
        display_title: "Child #" + body.inputs.request_id, actor: bot, triggering_actor: bot, event: "workflow_dispatch",
        path: ".github/workflows/" + file + ".yml", run_attempt: 1 };
      return;
    }
    if (path === "actions/runs/" + child.id) {
      clock += opts.timeout ? 360 * 60000 : 1;
      return { ...child, status: poll++ ? "completed" : "queued", conclusion: "success", ...opts.child };
    }
    if (path === "actions/runs/" + child.id + "/attempts/1/jobs?per_page=100") {
      const jobs = workflow(file).jobs;
      return { jobs: [{ name: (jobs.result ?? jobs.publish).name, conclusion: opts.skipped ? "skipped" : "success" }] };
    }
    throw Error("Unexpected API call to " + path);
  }
  return { posted, log, wait, start: (target = "app") =>
    releaseAfterCI(target, { ...env, ...opts.env }, { ...ci, ...opts.ci }, { api, run, log, wait, now: () => clock }) };
}

it("keeps the exact push proof during a concurrent manual CI run and links the verified child", async () => {
  const app = setup();
  await app.start();
  const request_id = "auto-25-55-" + head;
  expect(app.posted).toEqual([["guided-release", {
    request_id, credential_source: "dedicated", operation: "release", reason: expect.any(String), record_acceptance: "true",
  }]]);
  expect(app.wait).toHaveBeenCalledWith(30000);
  expect(app.log).toHaveBeenCalledWith(expect.stringContaining("https://github.com/" + repo + "/actions/runs/101"));
  const site = setup({ paths: "apps/site/page.tsx\0" });
  await site.start("site");
  expect(site.posted).toEqual([["hosting-images", { dedicated: "true", request_id }],
    ["guided-site-release", { request_id, operation: "release", reason: expect.any(String), hosting_run_id: "101", hosting_run_attempt: "1" }]]);
});

it("skips true docs-only CI and no-op app updates", async () => {
  for (const options of [{ docs: true }, { paths: "apps/site/index.tsx\0" }]) {
    const f = setup(options);
    await f.start();
    expect(f.posted).toEqual([]);
    expect(f.log).toHaveBeenCalledWith(expect.stringMatching(/No (app changes|release needed)/));
  }
});

it.each([{ ci: { event: "pull_request" } }, { ci: { head_repository: { full_name: "fork/repo" } } }, { ci: { head_sha: base } },
  { ci: { conclusion: "failure" } }, { env: { GITHUB_RUN_ATTEMPT: "2" } }, { env: { GITHUB_REF_PROTECTED: "false" } },
  { evidence: { id: 23 } }, { evidence: { event: "workflow_dispatch" } }, { evidence: { path: "different" } },
  { unsigned: true }, { incomplete: true }, { docs: true, incomplete: true }, { prior: [{ status: "waiting", id: 12 }] },
  { prior: [{ status: "completed", actor: bot, head_sha: head, display_title: "Child #auto-25-53-" + head }] },
])("does not start on untrusted or incomplete evidence %j", async opts => {
  const f = setup(opts);
  await expect(f.start()).rejects.toThrow();
  expect(f.posted).toEqual([]);
});

it.each([{ ambiguous: true }, { lost: true }, { timeout: true }, { skipped: true }, { move: true },
  { child: { run_attempt: 2 } }, { child: { actor: { ...bot, id: 2 } } }, { child: { head_sha: base } },
  { child: { path: "different" } }, { child: { conclusion: "failure" } }, { child: { event: "push" } },
])("never retries or promotes a missing, unverified or stale publication %j", async opts => {
  const f = setup(opts);
  await expect(f.start("site")).rejects.toThrow();
  expect(f.posted).toHaveLength(1);
});
