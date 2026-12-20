import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { azureCommand, inspectApp, releaseSite, validateTarget } from "../azure-site-image-release.mjs";
import { buildHostingImageReceipt } from "../migration/hosting-image-receipt.mjs";
import { checkSiteCandidate } from "../migration/site-candidate-smoke.mjs";
import { isActionsBot, isReleaseOperator, isReleaseOwner, isWorkflowOperator, readReleaseEvidence } from "./release-operator.mjs";
import { fullCiRun } from "./guided-release.mjs";

const repository = "Corgtexdotcom/corgtex";
const hash = value => createHash("sha256").update(value).digest("hex");
const sha256 = /^[a-f0-9]{64}$/;
const lifetime = 60 * 60 * 1000;

class Stop extends Error {}
function check(condition, message) {
  if (!condition) throw new Stop(message);
}

export async function trustedDispatch(env, read) {
  check(env.GITHUB_REPOSITORY === repository && env.GITHUB_EVENT_NAME === "workflow_dispatch"
    && env.GITHUB_WORKFLOW_REF === repository + "/.github/workflows/guided-site-release.yml@refs/heads/main"
    && env.GITHUB_REF === "refs/heads/main" && env.GITHUB_REF_PROTECTED === "true"
    && env.GITHUB_RUN_ATTEMPT === "1"
    && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) && /^[1-9]\d{0,19}$/.test(env.GITHUB_RUN_ID),
  "Start a fresh site dispatch from protected main with an authorized operator.");
  check(["preview", "release"].includes(env.SITE_OPERATION)
    && /^[1-9]\d{0,19}$/.test(env.HOSTING_RUN_ID) && /^[1-9]\d{0,3}$/.test(env.HOSTING_RUN_ATTEMPT),
  "Invalid operation or Hosting Images run identity.");
  const reason = env.RELEASE_INPUT_REASON ?? "";
  check(reason.trim().length >= 8 && reason.length <= 256 && !/[\r\n]/.test(reason), "Invalid release reason.");
  check(await isWorkflowOperator(env, read), "Use a release owner or a current repository administrator.");
}

async function requireHead(env, read) {
  const ref = await read("git/ref/heads/main");
  check(ref.object?.sha === env.GITHUB_SHA, "Superseded main. Publish and review a fresh release.");
}

export async function verifySource(env, read) {
  await trustedDispatch(env, read);
  await requireHead(env, read);
  const run = await read("actions/runs/" + env.HOSTING_RUN_ID);
  check(run.path === ".github/workflows/hosting-images.yml" && run.event === "workflow_dispatch"
    && run.head_repository?.full_name === repository && run.head_branch === "main"
    && run.head_sha === env.GITHUB_SHA && String(run.id) === env.HOSTING_RUN_ID
    && String(run.run_attempt) === env.HOSTING_RUN_ATTEMPT
    && run.status === "completed" && run.conclusion === "success"
    && (isActionsBot({ login: env.GITHUB_ACTOR, id: env.GITHUB_ACTOR_ID })
      ? isActionsBot(run.actor) && isActionsBot(run.triggering_actor)
        && run.display_title === "Hosting Images from main by github-actions[bot] #" + env.AUTO_REQUEST_ID
      : await isReleaseOperator(run.actor, read) && await isReleaseOperator(run.triggering_actor, read)),
  "Use the successful Hosting Images attempt for the exact main commit.");
  check(await fullCiRun(env.GITHUB_SHA, read, env.GITHUB_ACTOR === "github-actions[bot]"), "Complete full CI on this main commit before a site release.");
}

export function verifyReceipt(env, receipt) {
  const expected = buildHostingImageReceipt({ repository, gitSha: env.GITHUB_SHA,
    runId: env.HOSTING_RUN_ID, runAttempt: env.HOSTING_RUN_ATTEMPT,
    siteDigest: receipt?.images?.site?.digest, monitorDigest: receipt?.images?.monitor?.digest });
  check(isDeepStrictEqual(receipt, expected), "Published image receipt mismatch.");
  return expected;
}

export async function verifyApproval(env, read) {
  await trustedDispatch(env, read);
  check(env.SITE_OPERATION === "release", "Preview cannot execute.");
  // trustedDispatch just rechecked the matching live coordinator, CI and current protected main.
  if (isActionsBot({ login: env.GITHUB_ACTOR, id: env.GITHUB_ACTOR_ID })) return;
  const reviews = await read("actions/runs/" + env.GITHUB_RUN_ID + "/approvals");
  const siteReviews = reviews.filter(review => review.environments?.some(entry => entry.name === "site-release-approval"));
  check(siteReviews.length === 1 && siteReviews[0].state === "approved" && isReleaseOwner(siteReviews[0].user?.login),
  "Missing protected site owner approval for this run.");
}

const runDocker = args => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  timeout: 300000, maxBuffer: 8 * 1024 * 1024 }).trim();

// Extract the exercise from the published image without executing any of its code.
export function trialDigest(receipt, tmp, docker = runDocker) {
  const image = receipt.images.site.reference;
  docker(["pull", "--quiet", "--platform", "linux/amd64", image]);
  const config = JSON.parse(docker(["image", "inspect", "--format", "{{json .Config}}", image]));
  check(config.Labels?.["org.opencontainers.image.revision"] === receipt.sourceCommit
    && config.Env?.includes("CORGTEX_TRY=1"), "Published site has the wrong revision or exercise setting.");
  const id = docker(["create", "--network", "none", "--platform", "linux/amd64", image]);
  check(sha256.test(id), "Could not inspect candidate image.");
  const path = join(tmp, "site-trial.html");
  try {
    docker(["cp", id + ":/app/apps/site/.generated/Try-Corgtex.html", path]);
    check(lstatSync(path).isFile(), "Trial artifact is not a regular file.");
    const trial = readFileSync(path);
    check(trial.includes("<title>Try Corgtex") && trial.includes("friday-review"), "Invalid trial build.");
    return hash(trial);
  } finally {
    docker(["rm", id]);
  }
}

export async function readBaseline(env, az) {
  check(env.SITE_TARGET_JSON && env.AZURE_SUBSCRIPTION_ID, "Missing protected site target or Azure subscription.");
  const target = validateTarget(JSON.parse(env.SITE_TARGET_JSON));
  check(target.subscriptionId === env.AZURE_SUBSCRIPTION_ID && target.domains.includes("corgtex.com")
    && target.domains.every(host => ["corgtex.com", "www.corgtex.com"].includes(host)), "Wrong public site target.");
  const sub = ["--subscription", target.subscriptionId];
  const account = await az(["account", "show", ...sub, "--output", "json"]);
  check(account?.id === target.subscriptionId && account.state === "Enabled", "Wrong Azure subscription.");
  const registry = target.registryResourceId.split("/");
  const acr = await az(["acr", "show", ...sub, "--resource-group", registry[4], "--name", registry[8],
    "--query", "{id:id,loginServer:loginServer}", "--output", "json"]);
  check(acr?.id?.toLowerCase() === target.registryResourceId.toLowerCase() && acr.loginServer === target.registryServer,
    "Wrong site registry.");
  const app = await az(["containerapp", "show", ...sub, "--resource-group", target.resourceGroup,
    "--name", target.appName, "--output", "json"]);
  const before = inspectApp(app, target);
  const overrides = app.properties.template.containers[0].env ?? [];
  check(!overrides.some(item => item.name === "CORGTEX_TRY" && item.value !== "1"),
    "The live site overrides the exercise setting. Review it before publishing.");
  const host = app.properties.configuration.ingress.fqdn;
  check(typeof host === "string" && host.startsWith(target.appName + ".") && /^[a-z0-9.-]+\.azurecontainerapps\.io$/.test(host),
    "Unexpected site runtime hostname.");
  check(app.properties.provisioningState === "Succeeded" && before.revision && before.revision === before.readyRevision,
    "The current site is unsettled. Reconcile it first.");
  const previous = await az(["acr", "manifest", "show-metadata", ...sub, "--registry", registry[8],
    "--name", before.image.slice(target.registryServer.length + 1), "--query", "{digest:digest}", "--output", "json"]);
  check(previous?.digest === before.image.split("@")[1], "Previous site digest unavailable for recovery.");
  return { target, before, runtime: "https://" + host };
}

export function sitePlan(env, receipt, { target, before }, trial, expires) {
  check(sha256.test(trial) && Number.isSafeInteger(expires), "Incomplete site plan.");
  // Only allowlisted, public-safe evidence leaves the runner. The target is held separately.
  const proof = {
    schemaVersion: 1, run: env.GITHUB_RUN_ID, operation: env.SITE_OPERATION, reasonHash: hash(env.RELEASE_INPUT_REASON),
    source: receipt.sourceCommit, publication: receipt.workflowRun, targetHash: hash(JSON.stringify(target)),
    previous: before.image.split("@")[1], next: receipt.images.site.digest, trial, expires,
    configurationFingerprint: before.configurationFingerprint, templateFingerprint: before.templateFingerprint,
    revisionHash: hash(before.revision),
  };
  return { proof, plan: hash(JSON.stringify(proof)) };
}

// Restore only the minimal fields needed by the existing read-only reconcile
// operation. Keep private resource IDs out of the Actions artifact.
export function recoveryIntent(targetInput, { proof, plan }, approvedPlan) {
  const target = validateTarget(targetInput);
  check(plan === approvedPlan && hash(JSON.stringify(proof)) === plan && proof.operation === "release"
    && proof.targetHash === hash(JSON.stringify(target)), "Wrong plan or recovery target.");
  const image = digest => target.registryServer + "/corgtex/site@" + digest;
  return { schemaVersion: 1, target, image: image(proof.next), before: { image: image(proof.previous),
    configurationFingerprint: proof.configurationFingerprint, templateFingerprint: proof.templateFingerprint } };
}

// Never send the source token in argv. NoForce also protects the immutable tag
// when a concurrent importer wins after our read.
export async function importSite(env, target, receipt, az, wait = ms => new Promise(done => setTimeout(done, ms))) {
  const name = target.registryServer.split(".")[0];
  const alias = "hosting-" + receipt.workflowRun.id + "-" + receipt.workflowRun.attempt;
  const inspect = () => az(["acr", "repository", "show-tags", "--subscription", target.subscriptionId,
    "--name", name, "--repository", "corgtex/site", "--detail", "--query", "[?name=='" + alias + "'].digest", "--output", "json"]);
  const found = await inspect();
  check(Array.isArray(found), "Unable to inspect the site import tag.");
  if (found.length) {
    check(found.length === 1 && found[0] === receipt.images.site.digest, "Existing site tag has a different digest.");
    return;
  }
  check(env.GITHUB_TOKEN, "Missing package read access.");
  const directory = mkdtempSync(join(env.RUNNER_TEMP, "site-import-"));
  const file = join(directory, "request.json");
  try {
    writeFileSync(file, JSON.stringify({
      source: { registryUri: "ghcr.io", sourceImage: receipt.images.site.reference.slice("ghcr.io/".length),
        credentials: { username: env.GITHUB_ACTOR, password: env.GITHUB_TOKEN } },
      targetTags: ["corgtex/site:" + alias], mode: "NoForce",
    }), { mode: 0o600, flag: "wx" });
    await az(["rest", "--method", "post", "--subscription", target.subscriptionId, "--url",
      "https://management.azure.com" + target.registryResourceId + "/importImage?api-version=2025-11-01",
      "--body", "@" + file, "--output", "none"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (let i = 0; i < 36; i++) {
    await wait(5000);
    const result = await inspect();
    if (result.length) {
      check(result.length === 1 && result[0] === receipt.images.site.digest, "Imported site digest mismatch.");
      return;
    }
  }
  throw new Stop("Import unconfirmed. Inspect the registry before retrying.");
}

export async function smokeSite(origin, trial, expectedSha, fetchImpl = fetch) {
  check(/^[a-f0-9]{40}$/.test(expectedSha), "Missing approved site revision.");
  await checkSiteCandidate({ origin, signupOrigin: "https://selfserve.corgtex.com", expectedSha, fetchImpl });
  for (const path of ["/try", "/try?download=1"]) {
    const response = await fetchImpl(new URL(path, origin), { redirect: "error", signal: AbortSignal.timeout(30000) });
    check(response.status === 200 && response.headers.get("content-security-policy")?.includes("sandbox allow-scripts")
      && (path === "/try" || response.headers.get("content-disposition")?.startsWith("attachment;"))
      && hash(Buffer.from(await response.arrayBuffer())) === trial, "Exercise response differs from the approved image.");
  }
}

export async function executeSite(env, receipt, dependencies) {
  const { read, az, now = Date.now, stage = importSite, release = releaseSite, smoke = smokeSite, record } = dependencies;
  await verifyApproval(env, read);
  await verifySource(env, read);
  verifyReceipt(env, receipt);
  const { target, before, runtime } = await readBaseline(env, az);
  const { plan, proof } = sitePlan(env, receipt, { target, before }, env.TRIAL_SHA256, Number(env.PLAN_EXPIRES));
  const fresh = () => check(proof.expires > now() && proof.expires <= now() + lifetime && env.APPROVED_PLAN === plan,
    "Site plan changed or expired. Prepare a new run.");
  await requireHead(env, read);
  fresh();
  const image = target.registryServer + "/corgtex/site@" + receipt.images.site.digest;
  if (image !== before.image) await stage(env, target, receipt, az);
  fresh();
  const result = await release({ target, receipt, image, expectedCurrentImage: before.image,
    execute: true, confirmTarget: target.resourceId }, {
    az,
    async save(name, evidence) {
      if (name === "intent.json") {
        check(sitePlan(env, receipt, evidence, proof.trial, proof.expires).plan === plan, "Site drift after import.");
        await requireHead(env, read);
        fresh();
      } else if (name === "submitted.json") {
        fresh();
        record("Submitting the approved site image. Reconcile this plan before any further write if interrupted.");
      }
    },
  });
  check(result.status === "READY", "Site update unconfirmed. Reconcile the plan before another write.");
  record("Azure verified the candidate digest, configuration and ready revision.");
  for (const origin of [runtime, ...target.domains.map(domain => "https://" + domain)]) await smoke(origin, proof.trial, receipt.sourceCommit);
  record("Verified site revision, routes, sign-in links, exercise and download on the runtime and all public origins.");
}

async function main(mode, env) {
  if (mode === "restore") {
    const [, , , targetPath, proofPath, approvedPlan, out] = process.argv;
    const json = path => JSON.parse(readFileSync(path, "utf8"));
    const intent = recoveryIntent(json(targetPath), json(proofPath), approvedPlan);
    mkdirSync(out, { mode: 0o700 });
    writeFileSync(join(out, "intent.json"), JSON.stringify(intent), { mode: 0o600, flag: "wx" });
    return;
  }
  const read = path => readReleaseEvidence(path, env.GITHUB_TOKEN);
  if (mode === "source") return verifySource(env, read);
  if (mode === "approval") return verifyApproval(env, read);
  const receipt = verifyReceipt(env, JSON.parse(readFileSync(join(env.RUNNER_TEMP, "site-receipt", "receipt.json"), "utf8")));
  const record = text => appendFileSync(env.GITHUB_STEP_SUMMARY, text + "\n\n");
  if (mode === "execute") return executeSite(env, receipt, { read, az: azureCommand, record });
  check(mode === "prepare", "Unknown site release mode.");
  await trustedDispatch(env, read);
  const baseline = await readBaseline(env, azureCommand);
  const trial = trialDigest(receipt, env.RUNNER_TEMP);
  const expires = Date.now() + lifetime;
  const { plan, proof } = sitePlan(env, receipt, baseline, trial, expires);
  writeFileSync(join(env.RUNNER_TEMP, "site-plan.json"), JSON.stringify({ plan, proof }, null, 2), { flag: "wx", mode: 0o600 });
  appendFileSync(env.GITHUB_OUTPUT, "plan=" + plan + "\nexpires=" + expires + "\ntrial=" + trial + "\n");
  record(["### Public site • " + env.SITE_OPERATION, "Plan " + plan, "Source " + proof.source,
    "Build " + proof.publication.url, "Public domains " + baseline.target.domains.join(", "),
    "Target fingerprint " + proof.targetHash, "Previous " + proof.previous, "Candidate " + proof.next,
    "Exercise SHA-256 " + trial, "Review by " + new Date(expires).toISOString(),
    "Only the site image will change. Preview does not import or update anything."].join("\n\n"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = { ...process.env };
  delete process.env.GITHUB_TOKEN;
  delete process.env.SITE_TARGET_JSON;
  main(process.argv[2], env).catch(error => {
    console.error(error instanceof Stop ? error.message : "Site release failed. Check settings and evidence. Reconcile any submission before retrying.");
    process.exitCode = 1;
  });
}
