/**
 * Client Data Leak Prevention Check
 *
 * Scans committed source files for patterns that indicate private client
 * data has been accidentally committed to the public repo.
 *
 * Uses `git grep` for performance (searches git index, not filesystem).
 *
 * Exit code 0 = clean, exit code 1 = leak detected.
 */

import { spawnSync } from "node:child_process";

// ─── Client identifiers that MUST NOT appear in source code ───
// Add new client names here as they are onboarded.
const BLOCKED_PATTERNS = [
  "crina",
  "vilassarenca",
  "sleepcare",
  "seed-crina",
  "seed-industrial",
];

// ─── Files that are allowed to reference client names ───
const ALLOWLISTED_PATHS = [
  "scripts/check-client-data-leak.mjs",
  ".gitignore",
  "AGENTS.md",
];

// Historical fixed hotfix images predate MDX checks. Check their original
// file types when verifying those snapshots, and include MDX in ordinary CI.
const paths = ["*.ts", "*.tsx", "*.mjs", "*.js", "*.json", "*.yml", "*.yaml", "*.css", "*.sh", "*.md"];
if (process.argv.includes("--include-mdx")) paths.push("*.mdx");

const scan = spawnSync("git", [
  "grep", "-ilzF", ...BLOCKED_PATTERNS.flatMap(pattern => ["-e", pattern]), "--", ...paths,
], { encoding: "utf8" });
if (scan.error || ![0, 1].includes(scan.status)) {
  throw scan.error ?? new Error("Client data scan could not read the repository.");
}

const violations = scan.stdout.split("\0").filter(file => file && !ALLOWLISTED_PATHS.includes(file));
if (violations.length) {
  console.error("Client data check failed. Remove private identifiers from these files:");
  for (const file of violations) console.error(JSON.stringify(file));
  process.exitCode = 1;
} else {
  console.log("Client data check passed.");
}
