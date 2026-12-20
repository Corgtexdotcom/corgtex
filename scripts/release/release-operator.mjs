import { pathToFileURL } from "node:url";

const owners = new Set(["puncar-dev", "beepto-codex", "Corgtex-builder"]);
export const isReleaseOwner = login => owners.has(login);

// Dispatch and protected review are separate. Only GitHub can attest the
// operator's current repository role. Bind it to the account that ran the job.
export async function isReleaseOperator(actor, read) {
  const { login, id } = actor ?? {};
  if (isReleaseOwner(login)) return true;
  if (typeof login !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(login)
    || !/^[1-9]\d*$/.test(String(id))) return false;

  const result = await read("collaborators/" + login + "/permission");
  return result?.permission === "admin" && result.user?.login === login && String(result.user.id) === String(id);
}

// Only exact full-suite results from this repository qualify. A docs route
// reports green wrappers too, so require real build, DB, native and shard jobs.
export async function fullCiRun(source, read = readReleaseEvidence, pushOnly = false) {
  const { workflow_runs: runs } = await read("actions/workflows/ci.yml/runs?branch=main&head_sha=" + source + "&per_page=100");
  const last = runs.find(run => run.head_branch === "main" && run.head_sha === source
    && run.head_repository?.full_name === repository && ["push", "workflow_dispatch"].includes(run.event));
  if (pushOnly && (last?.event !== "push" || last.path !== ".github/workflows/ci.yml")) return null;
  if (!last || last.conclusion !== "success" || last.status !== "completed") return null;
  const { jobs } = await read("actions/runs/" + last.id + "/jobs?per_page=100");
  const required = ["Lint, Typecheck & Native Checks", "Lint, Typecheck & Test", "Build application and site",
    "Verify database fixtures and schema", ...Array.from({ length: 5 }, (_, i) => "Unit & Integration Tests (" + (i + 1) + "/5)")];
  return required.every(name => jobs.some(job => job.name === name && job.conclusion === "success")) ? last.id : null;
}

// A workflow token belongs to the whole repository. Require evidence of the
// active post-CI workflow and its successful main push, not just the bot name.
export const isActionsBot = actor => actor?.login === "github-actions[bot]" && String(actor.id) === "41898282";
const botLogin = "github-actions[bot]";
const repository = "Corgtexdotcom/corgtex";

export async function isWorkflowOperator(env, read) {
  const actor = { login: env.GITHUB_ACTOR, id: env.GITHUB_ACTOR_ID };
  if (actor.login !== botLogin) return isReleaseOperator(actor, read);

  const match = /^auto-([1-9]\d{0,18})-([1-9]\d{0,18})-([a-f0-9]{40})$/.exec(env.AUTO_REQUEST_ID);
  if (!isActionsBot(actor) || env.GITHUB_TRIGGERING_ACTOR !== botLogin || !match
    || env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_REPOSITORY !== repository
    || env.GITHUB_REF_PROTECTED !== "true" || env.GITHUB_REF !== "refs/heads/main"
    || env.GITHUB_RUN_ATTEMPT !== "1" || env.GITHUB_SHA !== match[3]) return false;

  const [, ciId, parentId, sha] = match;
  const workflow = file => env.GITHUB_WORKFLOW_REF === repository + "/.github/workflows/" + file + ".yml@refs/heads/main";
  const app = workflow("guided-release") && env.AUTO_OPERATION === "release"
    && env.AUTO_CREDENTIAL_SOURCE === "dedicated" && env.AUTO_RECORD_ACCEPTANCE === "true";
  const site = workflow("guided-site-release") && env.SITE_OPERATION === "release" && env.HOSTING_RUN_ATTEMPT === "1";
  const build = workflow("hosting-images") && env.AUTO_DEDICATED === "true";
  if (!app && !site && !build) return false;

  const parent = await read("actions/runs/" + parentId);
  if (String(parent.id) !== parentId || parent.path !== ".github/workflows/auto-release.yml"
    || parent.event !== "workflow_run" || parent.run_attempt !== 1 || parent.head_branch !== "main"
    || parent.head_repository?.full_name !== repository || parent.head_sha !== sha
    || parent.display_title !== "Release main after CI #" + ciId) return false;

  // Once a verified rollout has switched traffic the acceptance record must
  // follow the actual running SHA, even if a newer merge arrived meanwhile.
  if (!(app && env.GITHUB_JOB === "record")) {
    if (parent.status !== "in_progress" || (await read("git/ref/heads/main")).object?.sha !== sha) return false;
    const { jobs } = await read("actions/runs/" + parentId + "/attempts/1/jobs?per_page=100");
    if (!jobs.some(job => job.name === (app ? "Release app" : "Release site") && job.status === "in_progress")) return false;
  }
  return String(await fullCiRun(sha, read, true)) === ciId;
}

export async function readReleaseEvidence(path, token = process.env.GITHUB_TOKEN) {
  if (!token) throw new Error("GitHub token required for release verification.");
  const response = await fetch("https://api.github.com/repos/Corgtexdotcom/corgtex/" + path, {
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("Could not verify GitHub release evidence.");
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  isWorkflowOperator(process.env, readReleaseEvidence).then(allowed => {
    if (!allowed) throw new Error();
  }).catch(() => {
    console.error("::error::Cannot verify the release operator or protected main CI run.");
    process.exitCode = 1;
  });
}
