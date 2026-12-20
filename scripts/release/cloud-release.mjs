// One release coordinator. The exact production decision stays in GitHub.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isReleaseOperator, isReleaseOwner } from "./release-operator.mjs";

const repo = "Corgtexdotcom/corgtex";
const root = "repos/" + repo;
const settings = {
  app: ["release-images-main", "selfserve-release-validation", "selfserve-release-approval", "selfserve-release-record"],
  site: ["site-release-build", "site-release-read", "site-release-approval", "site-release-production"],
};

function api(path, method = "GET", body) {
  const args = ["api", "--hostname", "github.com", "--method", method, path];
  if (body) args.push("--input", "-");
  try {
    const result = execFileSync("gh", args, { input: JSON.stringify(body), encoding: "utf8",
      timeout: 45000, maxBuffer: 4000000, stdio: ["pipe", "pipe", "pipe"] });
    return result.trim() ? JSON.parse(result) : null;
  } catch (error) {
    const status = error.stderr?.match(/HTTP \d{3}/)?.[0] ?? "request failed";
    throw new Error("GitHub " + method + " " + path.split("?")[0] + " " + status + ". Inspect the run before retrying.");
  }
}

function requireFact(ok, message) {
  if (!ok) throw new Error(message);
}

export function verifyProtection(env, branches) {
  const reviewer = env.protection_rules?.find(rule => rule.type === "required_reviewers");
  requireFact(env.deployment_branch_policy?.custom_branch_policies === true && branches.total_count === 1
    && branches.branch_policies[0]?.type === "branch" && branches.branch_policies[0].name === "main",
  env.name + " must be restricted to main only.");
  if (env.name.endsWith("-approval")) {
    requireFact(reviewer?.reviewers?.some(r => r.type === "User" && isReleaseOwner(r.reviewer?.login)),
      "Missing release owner approval on " + env.name);
  } else {
    requireFact(!reviewer, "Additional reviewer required for " + env.name + ". Preserve its policy and check the environment selection.");
  }
}

// Creation is explicit, never an update to an existing environment. Start with
// zero matching refs. Never read, copy or generate credentials.
export function checkEnvironments(target, create, request = api, log = console.log, allowMissingRecord = false) {
  const list = request(root + "/environments?per_page=100");
  requireFact(list.total_count === list.environments.length, "Incomplete environment list.");
  const owner = list.environments.find(e => e.name === "selfserve-release-approval")?.protection_rules
    ?.find(rule => rule.type === "required_reviewers")?.reviewers.find(r => r.type === "User" && r.reviewer.login === "puncar-dev");
  const failures = [];
  let recordReady = false;
  for (const name of settings[target]) {
    const path = root + "/environments/" + name;
    try {
      let env = list.environments.find(item => item.name.toLowerCase() === name);
      requireFact(!env || env.name === name, "Check the existing environment name for " + name);
      if (!env && create && (name.startsWith("site-release-") || name === "selfserve-release-record")) {
        const approval = name.endsWith("-approval");
        requireFact(!approval || owner?.reviewer.id === 72890404, "Confirm the existing Selfserve release owner first.");
        request(path, "PUT", {
          deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
          ...(approval ? { reviewers: [{ type: "User", id: owner.reviewer.id }], prevent_self_review: false } : {}),
        });
        request(path + "/deployment-branch-policies", "POST", { name: "main", type: "branch" });
        env = request(path);
        log("Created empty main-only environment " + name);
      }
      requireFact(env, "Missing environment " + name);
      verifyProtection(env, request(path + "/deployment-branch-policies"));
      if (name === "selfserve-release-record") recordReady = true;
    } catch (error) {
      if (name === "selfserve-release-record" && allowMissingRecord) { log(error.message); continue; }
      failures.push(error.message);
      if (create && error.message.includes("HTTP 403")) break;
    }
  }
  requireFact(!failures.length, failures.join("\n"));
  return recordReady;
}

export async function coordinate(argv, { request = api, wait = sleep, log = console.log,
  id = () => randomBytes(8).toString("hex") } = {}) {
  const [target, mode = "preview", reason, ...rest] = argv;
  requireFact((Object.hasOwn(settings, target) || target === "both") && ["setup", "check", "preview", "release"].includes(mode)
    && !rest.length && (["check", "setup"].includes(mode) ? !reason
      : reason?.trim().length >= 8 && reason.length <= 256 && !/[\r\n]/.test(reason)),
  'Usage: npm run release:cloud -- app|site|both check|setup|preview|release ["short public reason for preview or release"]');
  const user = request("user");
  const actor = user.login;
  const allowed = mode === "setup" ? isReleaseOwner(actor)
    : await isReleaseOperator(user, path => request(root + "/" + path));
  requireFact(allowed, "Use an authorized release operator. Only release owners can run setup.");
  const head = () => request(root + "/git/ref/heads/main").object.sha;
  const sha = head();
  requireFact(/^[a-f0-9]{40}$/.test(sha), "Could not verify main.");
  const targets = target === "both" ? ["app", "site"] : [target];
  const ready = {};
  for (const name of targets) {
    ready[name] = checkEnvironments(name, mode === "setup", request, log, mode === "check" || mode === "preview");
  }
  if (mode === "setup") return log("Checked main-only policies. Verify dedicated credentials with check.");
  const run = async (file, inputs) => {
    const key = id();
    const workflow = root + "/actions/workflows/" + file + ".yml";
    requireFact(head() === sha, "Main changed. Start a new request.");
    const active = request(workflow + "/runs?branch=main&per_page=100").workflow_runs;
    const busy = active.find(row => row.status !== "completed");
    requireFact(!busy, "Inspect the unfinished " + file + " run " + busy?.id + " first.");
    log("Submitting " + file + " on " + sha + " #" + key);
    const args = Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, String(value)]));
    request(workflow + "/dispatches", "POST", { ref: "main", inputs: { ...args, request_id: key } });
    let runId;
    for (let poll = 0; poll < 24 && !runId; poll++) {
      await wait(2500);
      const rows = request(workflow + "/runs?event=workflow_dispatch&branch=main&per_page=30").workflow_runs;
      const matches = rows.filter(row => row.display_title?.endsWith(" #" + key) && row.actor?.login === actor);
      requireFact(matches.length <= 1, "Ambiguous workflow identity. Inspect GitHub Actions.");
      runId = matches[0]?.id;
    }
    requireFact(Number.isSafeInteger(runId), "Dispatch unconfirmed. Find the request ID in Actions before retrying.");
    const url = "https://github.com/" + repo + "/actions/runs/" + runId;
    log(url);
    let last;
    for (;;) {
      const current = request(root + "/actions/runs/" + runId);
      requireFact(current.head_sha === sha && current.head_branch === "main" && current.head_repository?.full_name === repo
        && current.event === "workflow_dispatch" && current.run_attempt === 1 && current.path === ".github/workflows/" + file + ".yml"
        && current.actor?.login === actor && current.display_title.endsWith(" #" + key), "Run identity changed. Inspect " + url);
      if (last !== current.status) log(current.status === "waiting"
        ? "Review the exact plan in GitHub. Waiting for the owner at " + url : file + " " + current.status);
      last = current.status;
      if (current.status === "completed") {
        requireFact(current.conclusion === "success", "Stopped with " + current.conclusion + ". Check " + url);
        const jobs = request(root + "/actions/runs/" + runId + "/attempts/1/jobs?per_page=100").jobs;
        const expected = { "hosting-images": "Build site and ops-monitor images", "guided-release": "Confirm the release outcome",
          "guided-site-release": "Require the requested site outcome", "release-readiness": "Summarize readiness" };
        requireFact(jobs.some(j => j.name === expected[file] && j.conclusion === "success"), "No successful completion proof. See " + url);
        return runId;
      }
      await wait(30000);
    }
  };
  // Confirm settings on both sides before starting a combined deployment.
  if (mode === "check" || (mode === "release" && target === "both")) {
    for (const name of targets) await run("release-readiness", { target: name, check_record: ready[name] });
    if (mode === "check") return;
  }
  if (targets.includes("app")) {
    await run("guided-release", {
      operation: mode, credential_source: "dedicated", record_acceptance: mode === "release", reason,
    });
  }
  if (targets.includes("site")) {
    const publication = await run("hosting-images", { dedicated: true });
    await run("guided-site-release", { operation: mode, reason, hosting_run_id: String(publication), hosting_run_attempt: "1" });
  }
  log("Verified " + target + " " + mode + " on " + sha + ".");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  coordinate(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
