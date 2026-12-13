import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Pin the same root descriptor that Managed Azure imports. Linux/amd64 is
// verified after pulling each pinned digest, including multi-platform indices.
export function resolveGuidedImages({ GITHUB_SHA, RECOVERY_SHA, BASELINE_SHA }, spawn = spawnSync) {
  if (![GITHUB_SHA, RECOVERY_SHA, BASELINE_SHA].every((sha) => /^[0-9a-f]{40}$/.test(sha))
    || RECOVERY_SHA === GITHUB_SHA) throw new Error("GUIDED_IMAGE_SOURCE_INVALID");

  const pinned = new Map();
  function inspect(sha, role) {
    const tag = `ghcr.io/corgtexdotcom/corgtex/${role}:sha-${sha}`;
    if (pinned.has(tag)) return pinned.get(tag);
    const result = spawn("docker", ["buildx", "imagetools", "inspect", "--format", "{{json .Manifest}}", tag],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 16_384 });
    if (result.error || result.signal || result.status !== 0) {
      // Only a confirmed absent candidate may be built. Never treat a registry
      // timeout, auth failure or missing recovery image as permission to publish.
      if (!result.error && !result.signal && result.status === 1 && sha === GITHUB_SHA && sha !== BASELINE_SHA
        && (result.stderr.includes(`${tag}: not found`) || /MANIFEST_UNKNOWN/.test(result.stderr))) return "";
      throw new Error(`Could not resolve ${tag}. Check GHCR read access and the protected recovery and baseline images.`);
    }
    let digest;
    try { digest = JSON.parse(result.stdout).digest; } catch { /* rejected below */ }
    if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
      throw new Error("GUIDED_IMAGE_DIGEST_INVALID");
    }
    pinned.set(tag, digest);
    return digest;
  }

  return {
    recovery_web_digest: inspect(RECOVERY_SHA, "web"),
    recovery_worker_digest: inspect(RECOVERY_SHA, "worker"),
    baseline_web_digest: inspect(BASELINE_SHA, "web"),
    web_digest: inspect(GITHUB_SHA, "web"),
    worker_digest: inspect(GITHUB_SHA, "worker"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [key, digest] of Object.entries(resolveGuidedImages(process.env))) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${digest}\n`);
  }
}
