import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { coordinate, verifyProtection } from "./cloud-release.mjs";

const repo = "Corgtexdotcom/corgtex";
const sha = "d".repeat(40);
const login = "puncar-dev";
const why = "Verify the shared release";
const main = { total_count: 1, branch_policies: [{ name: "main", type: "branch" }] };
const names = ["release-images-main", "selfserve-release-validation", "selfserve-release-approval",
  "selfserve-release-record", "site-release-build", "site-release-read", "site-release-approval", "site-release-production"];
const workflows = Object.fromEntries(["hosting-images", "guided-release", "guided-site-release", "release-readiness"].map(name =>
  [name, parse(readFileSync(".github/workflows/" + name + ".yml", "utf8"))]));
function environment(name) {
  return { name, deployment_branch_policy: { custom_branch_policies: true }, protection_rules: name.endsWith("-approval")
    ? [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login, id: 72890404 } }] }] : [] };
}

function simulate(options = {}) {
  const envs = names.filter(name => !options.exclude?.includes(name)).map(environment);
  const submitted = [], writes = [], messages = [];
  const user = { login: options.actor ?? login, id: 71 };
  let run, job, count = 0;
  function request(path, verb = "GET", body) {
    if (verb !== "GET") writes.push([path, verb, body]);
    if (path === "user") return user;
    if (path === "repos/" + repo + "/collaborators/" + user.login + "/permission") {
      return { permission: options.permission ?? "write", user };
    }
    expect(path.startsWith("repos/" + repo + "/")).toBe(true);
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: options.drift && submitted.length ? "c".repeat(40) : sha } };
    if (path.includes("/environments?")) return { environments: envs, total_count: envs.length };
    if (path.includes("/deployment-branch-policies")) return main;
    if (path.includes("/environments/")) {
      if (options.deny) throw Error("GitHub HTTP 403");
      return environment(path.split("/").at(-1));
    }
    if (path.includes("/runs?branch")) return { workflow_runs: options.busy ? [{ status: "waiting", id: 89 }] : [] };
    if (path.endsWith("/dispatches")) {
      expect(verb).toBe("POST");
      const file = path.split("/").at(-2).replace(".yml", "");
      const workflow = workflows[file];
      expect(workflow["run-name"]).toMatch(/ #\$\{\{ inputs.request_id \}\}$/);
      expect(body.ref).toBe("main");
      for (const input of Object.keys(body.inputs)) expect(Object.hasOwn(workflow.on.workflow_dispatch.inputs, input)).toBe(true);
      submitted.push([file, body.inputs]);
      run = { id: 1200 + submitted.length, path: ".github/workflows/" + file + ".yml", head_sha: sha,
        head_branch: "main", head_repository: { full_name: repo }, actor: user, event: "workflow_dispatch",
        run_attempt: 1, display_title: "Release #" + body.inputs.request_id };
      job = (workflow.jobs.result ?? workflow.jobs.summary ?? workflow.jobs.publish).name;
      count = 0;
      return;
    }
    if (path.includes("/runs?event")) return { workflow_runs: options.ambiguous ? [run, run] : [
      { ...run, actor: { login: "another" }, id: 23 }, { ...run, display_title: "Different", id: 24 }, run] };
    if (path.endsWith("/actions/runs/" + run.id)) return { ...run, status: count++ ? "completed" : "waiting",
      conclusion: "success", ...options.change };
    if (path.endsWith("/" + run.id + "/attempts/1/jobs?per_page=100")) {
      return { jobs: [{ name: job, conclusion: options.skipped ? "skipped" : "success" }] };
    }
    throw Error("Unexpected request " + path);
  }
  return { submitted, writes, messages, start: (...args) => coordinate(args, {
    request, wait: async () => {}, log: item => messages.push(item),
  }) };
}

describe("one release coordinator", () => {
  it("lets verified administrators run both releases but keeps setup restricted to the existing owners", async () => {
    const admin = simulate({ actor: "release-admin", permission: "admin" });
    await admin.start("both", "release", why);
    expect(admin.submitted.map(([file]) => file)).toEqual(["release-readiness", "release-readiness",
      "guided-release", "hosting-images", "guided-site-release"]);
    const setup = simulate({ actor: "release-admin", permission: "admin", exclude: ["site-release-approval"] });
    await expect(setup.start("site", "setup")).rejects.toThrow(/Only release owners/);
    expect(setup.writes).toEqual([]);
  });

  it("runs both settings checks and releases the same main in order, without reviewing its own plans", async () => {
    const f = simulate();
    await f.start("both", "release", why);
    expect(f.submitted.map(([file]) => file)).toEqual(["release-readiness", "release-readiness", "guided-release",
      "hosting-images", "guided-site-release"]);
    expect(f.submitted.map(([, inputs]) => inputs)).toMatchObject([{ target: "app", check_record: "true" },
      { target: "site", check_record: "false" }, { credential_source: "dedicated", operation: "release", record_acceptance: "true" },
      { dedicated: "true" }, { operation: "release", hosting_run_id: "1204", hosting_run_attempt: "1" }]);
    expect(f.writes.every(([path]) => path.endsWith("/dispatches"))).toBe(true);
    expect(f.messages.some(line => line.includes("Waiting for the owner"))).toBe(true);
  });
  it("supports diagnostic checks and previews before setting up the dedicated recorder", async () => {
    const f = simulate({ exclude: ["selfserve-release-record"] });
    await f.start("app", "check");
    await f.start("app", "preview", why);
    expect(f.submitted[0][1].check_record).toBe("false");
    expect(f.submitted[1][1].record_acceptance).toBe("false");
    await expect(f.start("app", "release", why)).rejects.toThrow(/Missing environment/);
    expect(f.writes).toHaveLength(2);
  });
  it("stops before the site plan if main moves after publishing", async () => {
    const f = simulate({ drift: true });
    await expect(f.start("site", "preview", why)).rejects.toThrow(/Main changed/);
    expect(f.submitted).toHaveLength(1);
  });
  it.each([[{ busy: true }, /unfinished/], [{ ambiguous: true }, /Ambiguous/], [{ skipped: true }, /completion proof/],
    [{ change: { run_attempt: 2 } }, /identity/], [{ change: { head_sha: "b".repeat(40) } }, /identity/],
    [{ change: { conclusion: "failure" } }, /failure/], [{ actor: "different" }, /authorized/],
    [{ exclude: ["site-release-read"] }, /Missing environment/]])("fails closed for %j", async (options, error) => {
    const f = simulate(options);
    await expect(f.start("both", "release", why)).rejects.toThrow(error);
    expect(f.submitted.length).toBeLessThanOrEqual(1);
  });
  it("only creates missing empty environments and copies the approved owner policy", async () => {
    const f = simulate({ exclude: ["site-release-approval"] });
    await f.start("both", "setup");
    expect(f.writes).toEqual([[expect.stringMatching(/site-release-approval$/), "PUT", {
      reviewers: [{ type: "User", id: 72890404 }], prevent_self_review: false,
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    }], [expect.stringMatching(/deployment-branch-policies$/), "POST", { name: "main", type: "branch" }]]);
  });
  it("stops when GitHub denies environment creation", async () => {
    const f = simulate({ exclude: names.slice(3), deny: true });
    await expect(f.start("both", "setup")).rejects.toThrow(/403/);
    expect(f.writes).toHaveLength(1);
  });
  it("rejects a missing owner or a tag with the same name as the branch", () => {
    expect(() => verifyProtection({ ...environment("site-release-approval"), protection_rules: [] }, main)).toThrow(/owner/);
    expect(() => verifyProtection(environment("site-release-approval"), {
      total_count: 1, branch_policies: [{ type: "tag", name: "main" }],
    })).toThrow(/main only/);
  });
});
