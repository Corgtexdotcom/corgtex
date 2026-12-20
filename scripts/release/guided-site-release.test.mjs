import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { expect, it, vi } from "vitest";
import { buildHostingImageReceipt } from "../migration/hosting-image-receipt.mjs";
import { executeSite, importSite, readBaseline, recoveryIntent, sitePlan, smokeSite, trustedDispatch, verifyApproval,
  trialDigest, verifyReceipt, verifySource } from "./guided-site-release.mjs";

const repo = "Corgtexdotcom/corgtex";
const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);
const prior = "sha256:" + "c".repeat(64);
const subscription = "11111111-1111-1111-1111-111111111111";
const base = "/subscriptions/" + subscription + "/resourceGroups/private-rg/providers";
const target = {
  purpose: "corgtex-public-site", subscriptionId: subscription, resourceGroup: "private-rg",
  appName: "private-site", containerName: "site", resourceId: base + "/Microsoft.App/containerApps/private-site",
  registryResourceId: base + "/Microsoft.ContainerRegistry/registries/siteacr",
  registryServer: "siteacr.azurecr.io", domains: ["corgtex.com", "www.corgtex.com"],
};
const source = { id: 12, run_attempt: 1, event: "workflow_dispatch", path: ".github/workflows/hosting-images.yml",
  actor: { login: "puncar-dev" }, triggering_actor: { login: "puncar-dev" },
  head_repository: { full_name: repo }, head_branch: "main", head_sha: sha, status: "completed", conclusion: "success" };
const receipt = buildHostingImageReceipt({ repository: repo, gitSha: sha, runId: "12", runAttempt: "1",
  siteDigest: digest, monitorDigest: "sha256:" + "d".repeat(64) });
const authorized = { state: "approved", user: { login: "beepto-codex" }, environments: [{ name: "site-release-approval" }] };
const env = {
  GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: "puncar-dev",
  GITHUB_WORKFLOW_REF: repo + "/.github/workflows/guided-site-release.yml@refs/heads/main", GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "true", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "99", GITHUB_SHA: sha,
  RELEASE_INPUT_REASON: "Public site exercise", HOSTING_RUN_ID: "12", HOSTING_RUN_ATTEMPT: "1",
  SITE_OPERATION: "release", SITE_TARGET_JSON: JSON.stringify(target), AZURE_SUBSCRIPTION_ID: subscription,
  GITHUB_TOKEN: "never-print-this-token", TRIAL_SHA256: "e".repeat(64), PLAN_EXPIRES: "100000",
};
const ciJobs = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
  "Verify database fixtures and schema", ...[1, 2, 3, 4, 5].map(i => "Unit & Integration Tests (" + i + "/5)")];
function github(path) {
  if (path === "git/ref/heads/main") return { object: { sha } };
  if (path === "actions/runs/12") return source;
  if (path === "actions/runs/99/approvals") return [authorized];
  if (path.startsWith("actions/workflows/ci.yml/runs?")) return { workflow_runs: [{ ...source, id: 13 }] };
  if (path.startsWith("actions/runs/13/jobs?")) return { jobs: ciJobs.map(name => ({ name, conclusion: "success" })) };
  throw new Error("Unexpected request");
}

it("uses a protected site-only workflow with preview default and a single review tied to this plan", () => {
  const workflow = parse(readFileSync(".github/workflows/guided-site-release.yml", "utf8"));
  expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
  expect(workflow.on.workflow_dispatch.inputs.operation.default).toBe("preview");
  expect(workflow.concurrency).toEqual({ group: "fleet-release", "cancel-in-progress": false });
  const { prepare, approve, automatic, execute, result } = workflow.jobs;
  expect(prepare.environment).toBe("site-release-read");
  expect(prepare.permissions.packages).toBe("read");
  expect(approve.environment).toBe("site-release-approval");
  expect(approve.needs).toBe("prepare");
  expect(approve.name).toContain("needs.prepare.outputs.plan");
  expect(approve.permissions).toEqual({ contents: "read", actions: "read" });
  expect(execute.environment).toBe("site-release-production");
  expect(approve.if).toContain("github.actor != 'github-actions[bot]'");
  expect(automatic.if).toContain("github.actor == 'github-actions[bot]'");
  expect(automatic.environment).toBeUndefined();
  expect(automatic.steps.at(-1)).toEqual(approve.steps.at(-1));
  expect(execute.needs).toEqual(["prepare", "approve", "automatic"]);
  expect(execute.if).toContain("needs.automatic.result == 'success'");
  expect(execute.if).toContain("!cancelled()");
  expect(execute.if).toContain("needs.approve.result == 'success'");
  expect(execute.steps.at(-1).env.APPROVED_PLAN).toContain("needs.prepare.outputs.plan");
  expect(result.steps[0].run).toContain("release:success:success:success");
  expect(JSON.stringify(workflow)).not.toMatch(/selfserve-release|fleet-release-production|GHCR_IMPORT_TOKEN/);
});

it("requires a fresh authorized main run, exact CI, published receipt, source, and attempt", async () => {
  await verifySource(env, github);
  expect(verifyReceipt(env, receipt)).toEqual(receipt);
  for (const key of Object.keys(env).filter(key => !["SITE_TARGET_JSON", "AZURE_SUBSCRIPTION_ID", "GITHUB_TOKEN",
    "TRIAL_SHA256", "PLAN_EXPIRES"].includes(key))) {
    await expect(trustedDispatch({ ...env, [key]: "bad" }, github)).rejects.toThrow();
  }
  for (const override of [{ head_sha: "c".repeat(40) }, { run_attempt: 2 }, { path: "other" }, { head_branch: "old" },
    { conclusion: "failure" }, { head_repository: {} }, { triggering_actor: { login: "outsider" } }]) {
    await expect(verifySource(env, path => path === "actions/runs/12" ? { ...source, ...override } : github(path))).rejects.toThrow();
  }
  await expect(verifySource(env, path => path.startsWith("actions/workflows/") ? { workflow_runs: [] } : github(path))).rejects.toThrow();
  expect(() => verifyReceipt(env, { ...receipt, sourceCommit: "c".repeat(40) })).toThrow();
  expect(() => verifyReceipt({ ...env, HOSTING_RUN_ID: "42" }, receipt)).toThrow();
});

it("checks the site operator and both publication actors independently of the owner review", async () => {
  const admin = { login: "release-admin", id: 71 };
  const operator = { ...env, GITHUB_ACTOR: admin.login, GITHUB_ACTOR_ID: "71" };
  const read = (overrides = {}) => path => {
    if (path === "actions/runs/12") return { ...source, actor: admin, triggering_actor: admin, ...overrides };
    if (path === "collaborators/release-admin/permission") return { user: admin, permission: "admin" };
    return github(path);
  };
  await verifySource(operator, read());
  await verifyApproval(operator, read());
  for (const field of ["actor", "triggering_actor"]) {
    await expect(verifySource(operator, read({ [field]: { ...admin, id: 72 } }))).rejects.toThrow(/Hosting Images/);
  }
  await expect(verifyApproval(operator, path => path.endsWith("/approvals")
    ? [{ ...authorized, user: admin }] : read()(path))).rejects.toThrow(/owner approval/);
});

it("requires an authenticated site review on this run even if GitHub created an empty environment", async () => {
  await verifyApproval(env, github);
  for (const history of [[], [{ ...authorized, state: "rejected" }], [{ ...authorized, user: { login: "other" } }],
    [authorized, { ...authorized, state: "rejected" }],
    [{ ...authorized, environments: [{ name: "selfserve-release-approval" }] }]]) {
    await expect(verifyApproval(env, () => history)).rejects.toThrow();
  }
  await expect(verifyApproval({ ...env, SITE_OPERATION: "preview" }, github)).rejects.toThrow();
});

function fixture() {
  const container = { name: "site", image: target.registryServer + "/corgtex/site@" + prior, env: [{ name: "X", value: "hidden" }] };
  const ingress = { external: true, allowInsecure: false, targetPort: 3000, fqdn: "private-site.region.azurecontainerapps.io",
    customDomains: target.domains.map(name => ({ name, bindingType: "SniEnabled",
      certificateId: base + "/Microsoft.App/managedEnvironments/site/managedCertificates/cert" })) };
  const app = { id: target.resourceId, name: target.appName, type: "Microsoft.App/containerApps", resourceGroup: target.resourceGroup,
    properties: { workloadProfileName: "Consumption", provisioningState: "Succeeded", latestRevisionName: "old", latestReadyRevisionName: "old",
      configuration: { activeRevisionsMode: "Single", ingress, registries: [{ server: target.registryServer }] },
      template: { containers: [container] } } };
  const az = vi.fn(async args => {
    expect(args).toContain(subscription);
    if (args[0] === "account") return { id: subscription, state: "Enabled" };
    if (args[0] === "acr" && args[1] === "show") return { id: target.registryResourceId, loginServer: target.registryServer };
    if (args[1] === "manifest") return { digest: args.includes("corgtex/site@" + prior) ? prior : digest };
    if (args[1] === "show") return structuredClone(app);
    if (args[1] === "update") {
      expect(args[args.indexOf("--container-name") + 1]).toBe("site");
      container.image = args[args.indexOf("--image") + 1];
      app.properties.latestRevisionName = app.properties.latestReadyRevisionName = "new";
      return;
    }
    if (args[1] === "revision") return { name: "new", id: target.resourceId + "/revisions/new",
      properties: { template: app.properties.template, active: true, provisioningState: "Provisioned", healthState: "Healthy", runningState: "Running" } };
    throw new Error("Unexpected provider operation");
  });
  return { az, app, stage: vi.fn(), smoke: vi.fn(), read: github, now: () => 100, record: vi.fn() };
}

async function prepare(deps) {
  const baseline = await readBaseline(env, deps.az);
  const result = sitePlan(env, receipt, baseline, env.TRIAL_SHA256, Number(env.PLAN_EXPIRES));
  expect(JSON.stringify(result)).not.toMatch(/private-rg|private-site|hidden|never-print|azurecr/);
  expect(result.proof.previous).toBe(prior);
  return { ...env, APPROVED_PLAN: result.plan };
}

it("uses the real image-only writer once, then checks the runtime and all bound public domains", async () => {
  const deps = fixture();
  const bound = await prepare(deps);
  expect(deps.az.mock.calls.every(([args]) => !args.includes("update"))).toBe(true);
  await executeSite(bound, receipt, deps);
  expect(deps.stage).toHaveBeenCalledOnce();
  expect(deps.az.mock.calls.filter(([args]) => args.includes("update"))).toHaveLength(1);
  for (const args of deps.smoke.mock.calls) expect(args[2]).toBe(receipt.sourceCommit);
  expect(deps.smoke.mock.calls.map(args => args[0])).toEqual([
    "https://private-site.region.azurecontainerapps.io", "https://corgtex.com", "https://www.corgtex.com",
  ]);
});

it("can recover the exact prior image privately from the original approved evidence", async () => {
  const deps = fixture();
  const baseline = await readBaseline(env, deps.az);
  const plan = sitePlan(env, receipt, baseline, env.TRIAL_SHA256, Number(env.PLAN_EXPIRES));
  expect(recoveryIntent(target, plan, plan.plan)).toEqual({ schemaVersion: 1, target,
    image: target.registryServer + "/corgtex/site@" + digest, before: {
      image: baseline.before.image, configurationFingerprint: baseline.before.configurationFingerprint,
      templateFingerprint: baseline.before.templateFingerprint,
    } });
  expect(() => recoveryIntent({ ...target, domains: ["example.com"] }, plan, plan.plan)).toThrow();
  expect(() => recoveryIntent(target, plan, "different")).toThrow();
  plan.proof.previous = digest;
  expect(() => recoveryIntent(target, plan, plan.plan)).toThrow();
});

it("fails closed on missing settings, timeouts, target changes, drift and superseded main", async () => {
  const deps = fixture();
  const bound = await prepare(deps);
  for (const changes of [{ SITE_TARGET_JSON: "" }, { AZURE_SUBSCRIPTION_ID: "other" }, { GITHUB_RUN_ID: "44" },
    { HOSTING_RUN_ID: "13" }, { TRIAL_SHA256: "f".repeat(64) }, { APPROVED_PLAN: "" }, { RELEASE_INPUT_REASON: "Another reason" }]) {
    await expect(executeSite({ ...bound, ...changes }, receipt, deps)).rejects.toThrow();
  }
  await expect(executeSite(bound, receipt, { ...deps, now: () => 100000 })).rejects.toThrow();
  await expect(executeSite(bound, receipt, { ...deps, read: path => path.startsWith("git/") ? {} : github(path) })).rejects.toThrow();
  expect(deps.stage).not.toHaveBeenCalled();
  deps.stage.mockImplementation(() => { deps.app.properties.template.containers[0].env[0].value = "changed"; });
  await expect(executeSite(bound, receipt, deps)).rejects.toThrow(/drift/);
  expect(deps.az.mock.calls.every(([args]) => !args.includes("update"))).toBe(true);
});

it("stops before import on a disabled exercise and before the update if main advances during import", async () => {
  const deps = fixture();
  const bound = await prepare(deps);
  const overrides = deps.app.properties.template.containers[0].env;
  overrides.push({ name: "CORGTEX_TRY", value: "0" });
  await expect(executeSite(bound, receipt, deps)).rejects.toThrow(/overrides/);
  expect(deps.stage).not.toHaveBeenCalled();
  overrides.pop();
  const read = path => path.startsWith("git/") && deps.stage.mock.calls.length ? {} : github(path);
  await expect(executeSite(bound, receipt, { ...deps, read })).rejects.toThrow(/Superseded/);
  expect(deps.stage).toHaveBeenCalledOnce();
  expect(deps.az.mock.calls.every(([args]) => !args.includes("update"))).toBe(true);
});

it("imports by digest without a token in argv, never overwrites aliases and confirms the import", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "site-import-test-"));
  try {
    let imports = 0;
    const az = async args => {
      expect(args.join(" ")).not.toContain(env.GITHUB_TOKEN);
      if (args[0] === "acr") return imports ? [digest] : [];
      expect(args[0]).toBe("rest");
      const path = args[args.indexOf("--body") + 1].slice(1);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      const body = JSON.parse(readFileSync(path, "utf8"));
      expect(body.source.sourceImage).toBe("corgtexdotcom/corgtex/site@" + digest);
      expect(body.source.credentials.password).toBe(env.GITHUB_TOKEN);
      expect(body.mode).toBe("NoForce");
      expect(body.targetTags).toEqual(["corgtex/site:hosting-12-1"]);
      imports++;
    };
    for (let i = 0; i < 2; i++) await importSite({ ...env, RUNNER_TEMP: tmp }, target, receipt, az, async () => {});
    expect(imports).toBe(1);
    expect(readdirSync(tmp)).toEqual([]);
    await expect(importSite(env, target, receipt, async () => [prior])).rejects.toThrow(/different digest/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

it("extracts the enabled exercise from the exact published revision without running the image", () => {
  const tmp = mkdtempSync(join(tmpdir(), "site-trial-test-"));
  try {
    const trial = "<title>Try Corgtex</title>friday-review";
    const config = { Labels: { "org.opencontainers.image.revision": sha }, Env: ["CORGTEX_TRY=1"] };
    const docker = vi.fn(args => {
      if (args[0] === "image") return JSON.stringify(config);
      if (args[0] === "create") return "1".repeat(64);
      if (args[0] === "cp") writeFileSync(args.at(-1), trial);
    });
    expect(trialDigest(receipt, tmp, docker)).toBe(createHash("sha256").update(trial).digest("hex"));
    expect(docker.mock.calls.map(([args]) => args[0])).toEqual(["pull", "image", "create", "cp", "rm"]);
    expect(docker.mock.calls.slice(0, 3).every(([args]) => args.at(-1) === receipt.images.site.reference)).toBe(true);
    config.Env = [];
    expect(() => trialDigest(receipt, tmp, docker)).toThrow(/exercise setting/);
    config.Env = ["CORGTEX_TRY=1"];
    config.Labels = {};
    expect(() => trialDigest(receipt, tmp, docker)).toThrow(/revision/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

it("checks both live exercise endpoints against the published bytes and rejects stale downloads", async () => {
  const trial = createHash("sha256").update("exercise").digest("hex");
  const respond = async url => {
    if (url.pathname === "/api/health") return Response.json({ status: "ok", app: "corgtex-site", gitSha: sha });
    if (url.pathname === "/try") return new Response("exercise", { headers: {
      "Content-Security-Policy": "sandbox allow-scripts allow-modals",
      "Content-Disposition": url.search ? "attachment; filename=x" : "inline",
    } });
    const prefix = "https://selfserve.corgtex.com" + (url.pathname.startsWith("/es") ? "/es" : "");
    return new Response(["login", "signup", "login", "demo"].map(path => '<a href="' + prefix + "/" + path + '"></a>').join("") + "/es/about");
  };
  await smokeSite("https://corgtex.com", trial, sha, respond);
  await expect(smokeSite("https://corgtex.com", trial, sha, url => url.search ? new Response("old") : respond(url))).rejects.toThrow();
});

it.each([undefined, "unknown", "b".repeat(40)])("rejects an absent or stale public build %s even if the exercise is unchanged", async gitSha => {
  const respond = vi.fn(async () => Response.json({ status: "ok", app: "corgtex-site", gitSha }));
  await expect(smokeSite("https://corgtex.com", env.TRIAL_SHA256, receipt.sourceCommit, respond)).rejects.toThrow(/revision/);
  expect(respond).toHaveBeenCalledOnce();
  expect(respond.mock.calls[0][0].pathname).toBe("/api/health");
  expect(respond.mock.calls[0][1].cache).toBe("no-store");
});

it("accepts only the live post-CI release and its own website publication", async () => {
  const bot = { login: "github-actions[bot]", id: 41898282 };
  const automatic = { ...env, GITHUB_ACTOR: bot.login, GITHUB_ACTOR_ID: String(bot.id),
    GITHUB_TRIGGERING_ACTOR: bot.login, AUTO_REQUEST_ID: "auto-13-42-" + sha };
  const parent = { ...source, id: 42, path: ".github/workflows/auto-release.yml", event: "workflow_run",
    status: "in_progress", conclusion: null, display_title: "Release main after CI #13" };
  const publication = { ...source, actor: bot, triggering_actor: bot,
    display_title: "Hosting Images from main by github-actions[bot] #" + automatic.AUTO_REQUEST_ID };
  const read = (override = {}) => path => {
    if (path === "actions/runs/42") return { ...parent, ...override.parent };
    if (path === "actions/runs/42/attempts/1/jobs?per_page=100") {
      return { jobs: [{ name: "Release site", status: "in_progress", ...override.job }] };
    }
    if (path === "actions/runs/12") return { ...publication, ...override.publication };
    if (path.startsWith("actions/workflows/ci.yml/")) {
      return { workflow_runs: [{ ...source, id: 13, path: ".github/workflows/ci.yml", event: "push", ...override.ci }] };
    }
    if (path.endsWith("/approvals")) throw new Error("Unexpected manual approval lookup");
    return github(path);
  };
  await verifySource(automatic, read());
  await verifyApproval(automatic, read());
  for (const change of [{ GITHUB_ACTOR_ID: "8" }, { GITHUB_TRIGGERING_ACTOR: "puncar-dev" },
    { AUTO_REQUEST_ID: "auto-13-42-" + "c".repeat(40) }, { HOSTING_RUN_ATTEMPT: "2" }, { SITE_OPERATION: "preview" }]) {
    await expect(verifyApproval({ ...automatic, ...change }, read())).rejects.toThrow();
  }
  for (const parentChange of [{ path: ".github/workflows/ci.yml" }, { head_repository: {} }, { display_title: "other" },
    { run_attempt: 2 }, { status: "completed" }, { event: "pull_request" }, { head_sha: "b".repeat(40) }]) {
    await expect(verifyApproval(automatic, read({ parent: parentChange }))).rejects.toThrow();
  }
  for (const override of [{ job: { name: "Release app" } }, { job: { status: "completed" } },
    { ci: { event: "workflow_dispatch" } }, { ci: { conclusion: "failure" } }, { ci: { id: 14 } },
    { publication: { actor: source.actor } }, { publication: { triggering_actor: { ...bot, id: 7 } } },
    { publication: { display_title: "Hosting Images from a different release" } }]) {
    await expect(verifySource(automatic, read(override))).rejects.toThrow();
  }
});
