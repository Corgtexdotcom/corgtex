import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { fullCiRun, isActionsBot } from "./release-operator.mjs";

const repo = "Corgtexdotcom/corgtex";
const actions = "https://github.com/" + repo + "/actions/runs/";
const sha = /^[a-f0-9]{40}$/;
const proof = {
  "guided-release": "Confirm the release outcome",
  "hosting-images": "Build site and ops-monitor images",
  "guided-site-release": "Require the requested site outcome",
};

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function github(path, body) {
  const args = ["api", "--hostname", "github.com", "--method", body ? "POST" : "GET", "repos/" + repo + "/" + path];
  if (body) args.push("--input", "-");
  try {
    const output = execFileSync("gh", args, { input: JSON.stringify(body), encoding: "utf8",
      timeout: 45000, maxBuffer: 8000000, stdio: "pipe" });
    return output.trim() ? JSON.parse(output) : null;
  } catch {
    throw new Error("GitHub request failed for " + path.split("?")[0] + ". Inspect Actions before retrying.");
  }
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: "pipe", maxBuffer: 8000000 });
}

// A prior push may have been superseded or blocked. Cover every change since
// acceptance, including deletions and both sides of renames across directories.
export function appChanged(base, head, run = git) {
  check(sha.test(base) && sha.test(head), "Missing accepted Selfserve commit.");
  run("merge-base", "--is-ancestor", base, head);
  const paths = run("diff", "--name-only", "-z", "--no-renames", base + "..." + head, "--");
  return paths.split("\0").some(path => path && path !== "deploy/Dockerfile.site"
    && !/^(?:\.github|docs|scripts\/release)\//.test(path)
    && !/^(?:README|CONTRIBUTING|CHANGELOG|AGENTS)\.md$/.test(path)
    && (!path.startsWith("apps/site/") || path === "apps/site/package.json"));
}

function docsOnly(jobs) {
  const result = name => jobs.find(job => job.name === name)?.conclusion;
  return result("Docs Validation") === "success" && result("Select application checks") === "success"
    && ["Build application and site", "Verify database fixtures and schema", "Lint, Typecheck & Native Checks"]
      .every(name => result(name) === "skipped");
}

export async function releaseAfterCI(target, env, ci, { api = github, run = git, log = console.log,
  wait = sleep, now = Date.now } = {}) {
  const head = env.GITHUB_SHA;
  check(["app", "site"].includes(target) && env.GITHUB_REPOSITORY === repo && env.GITHUB_EVENT_NAME === "workflow_run"
    && env.GITHUB_WORKFLOW_REF === repo + "/.github/workflows/auto-release.yml@refs/heads/main"
    && env.GITHUB_REF === "refs/heads/main" && env.GITHUB_REF_PROTECTED === "true"
    && env.GITHUB_RUN_ATTEMPT === "1" && /^[1-9]\d*$/.test(env.GITHUB_RUN_ID)
    && Number.isSafeInteger(ci.id) && ci.id > 0 && ci.path === ".github/workflows/ci.yml" && ci.event === "push"
    && ci.status === "completed" && ci.conclusion === "success" && ci.head_repository?.full_name === repo
    && ci.head_branch === "main" && sha.test(head) && ci.head_sha === head && run("rev-parse", "HEAD").trim() === head,
  "Expected successful CI on the exact protected main checkout.");
  const request = "auto-" + ci.id + "-" + env.GITHUB_RUN_ID + "-" + head;
  log("### Release " + target + " from [CI #" + ci.id + "](" + actions + ci.id + ") on " + head);
  function checkMain() {
    const branch = api("branches/main");
    check(branch.protected && branch.commit?.sha === head && branch.commit.commit?.verification?.verified === true,
      "Main changed or its signature or protection could not be verified.");
  }
  checkMain();
  const full = await fullCiRun(head, api, true);
  if (!full && docsOnly(api("actions/runs/" + ci.id + "/jobs?per_page=100").jobs)) {
    return log("Documentation-only CI. No release needed.");
  }
  check(full === ci.id, "Missing full CI evidence for this push.");
  if (target === "app" && !appChanged(env.SELFSERVE_VALIDATION_ACCEPTED_SHA, head, run)) {
    return log("No app changes since the accepted Selfserve release.");
  }

  const deadline = now() + 330 * 60 * 1000;
  async function dispatch(file, inputs) {
    const workflow = "actions/workflows/" + file + ".yml";
    const runs = () => api(workflow + "/runs?branch=main&per_page=100").workflow_runs;
    const prior = runs();
    const busy = prior.find(row => row.status !== "completed");
    check(!busy, "Inspect unfinished " + file + " run " + actions + busy?.id);
    check(!prior.some(row => row.head_sha === head && isActionsBot(row.actor)
      && row.display_title?.includes(" #auto-")), "Automatic " + file + " already submitted for this commit.");
    check(now() < deadline, "Monitoring window closed. Check previous releases before dispatching.");
    checkMain();
    log("Submitting " + file + " with request " + request);
    api(workflow + "/dispatches", { ref: "main", inputs: { ...inputs, request_id: request } });
    const matches = row => row.display_title?.endsWith(" #" + request);
    let id;
    for (let attempt = 0; attempt < 24 && !id; attempt++) {
      await wait(2500);
      const found = runs().filter(matches);
      check(found.length <= 1, "Ambiguous " + file + " request. Inspect Actions.");
      id = found[0]?.id;
    }
    check(Number.isSafeInteger(id) && id > 0, "Dispatch unconfirmed. Find the request in Actions before retrying.");
    log("[" + file + " #" + id + "](" + actions + id + ")");
    const path = "actions/runs/" + id;
    while (now() < deadline) {
      const child = api(path);
      check(child.id === id && matches(child) && child.head_repository?.full_name === repo && child.head_branch === "main"
        && child.head_sha === head && child.event === "workflow_dispatch" && child.path === ".github/workflows/" + file + ".yml"
        && child.run_attempt === 1 && isActionsBot(child.actor) && isActionsBot(child.triggering_actor),
      "Child release identity mismatch. Inspect " + actions + id);
      if (child.status === "completed") {
        check(child.conclusion === "success", "Release did not succeed. Inspect " + actions + id);
        const { jobs } = api(path + "/attempts/1/jobs?per_page=100");
        check(jobs.some(job => job.name === proof[file] && job.conclusion === "success"),
          "Missing completion proof. Inspect " + actions + id);
        return String(id);
      }
      await wait(30000);
    }
    throw new Error("Monitoring timed out. Check " + actions + id + " before starting another release.");
  }

  const reason = "Release protected main after CI " + ci.id;
  if (target === "app") {
    await dispatch("guided-release", { operation: "release", credential_source: "dedicated", record_acceptance: "true", reason });
  } else {
    const publication = await dispatch("hosting-images", { dedicated: "true" });
    await dispatch("guided-site-release", { operation: "release", hosting_run_id: publication, hosting_run_attempt: "1", reason });
  }
  log("Verified " + target + " release on " + head + ".");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const log = message => {
    console.log(message);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n\n");
  };
  const { workflow_run } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  releaseAfterCI(process.argv[2], process.env, workflow_run, { log }).catch(error => {
    log("Stopped. " + error.message);
    process.exitCode = 1;
  });
}
