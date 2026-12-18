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

export function isWorkflowOperator(env, read) {
  return isReleaseOperator({ login: env.GITHUB_ACTOR, id: env.GITHUB_ACTOR_ID }, read);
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
    console.error("::error::Cannot verify a release owner or current Corgtex repository administrator.");
    process.exitCode = 1;
  });
}
