import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { expect, it } from "vitest";

const { scope } = parse(readFileSync(".github/workflows/ci.yml", "utf8")).jobs;
const select = scope.steps.find(step => step.id === "select");
const scan = resolve("scripts/check-client-data-leak.mjs");

function repository(onTestFinished) {
  const cwd = mkdtempSync(join(tmpdir(), "ci-scope-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file, contents = "example") => writeFileSync(join(cwd, file), contents);
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  const route = (before, event = "push", head = "") => {
    const temp = join(cwd, ".git");
    const output = join(temp, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-c", select.run], {
      cwd, stdio: "pipe",
      env: { ...process.env, GITHUB_EVENT_NAME: event, PR_HEAD: head, BEFORE: before, RUNNER_TEMP: temp, GITHUB_OUTPUT: output },
    });
    return readFileSync(output, "utf8").trim();
  };
  git("init", "-b", "main");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  mkdirSync(join(cwd, "docs/see"), { recursive: true });
  write("code.ts");
  write("docs/see/home.mdx", "home");
  return { cwd, git, write, commit, route, base: commit() };
}

it("checks the PR merge tree and refuses ambiguous history or mismatched heads", ({ onTestFinished }) => {
  expect(scope.steps[0].with).toEqual({ "fetch-depth": 0, "persist-credentials": false });
  expect(select.env).toEqual({ BEFORE: "${{ github.event.before }}", PR_HEAD: "${{ github.event.pull_request.head.sha }}" });
  const { git, write, commit, base, route } = repository(onTestFinished);
  git("switch", "-c", "topic");
  write("docs/see/home.mdx", "new");
  const head = commit();
  expect(route(base, "pull_request", head)).toBe("route=full");
  git("switch", "main");
  write("code.ts", "main advanced");
  commit();
  git("merge", "--no-ff", "topic", "-m", "merge");
  expect(route(base, "pull_request", head)).toBe("route=docs");
  expect(route(base, "pull_request", base)).toBe("route=full");
  expect(route(base)).toBe("route=full");
});

it("only allows ordinary MDX pages across the entire push", ({ onTestFinished }) => {
  const { cwd, git, write, commit, base, route } = repository(onTestFinished);
  write("docs/page.mdx");
  const added = commit();
  expect(route(base)).toBe("route=docs");
  for (const event of ["merge_group", "workflow_dispatch", "workflow_call"]) expect(route(base, event)).toBe("route=full");
  for (const before of ["", added, "a".repeat(40)]) expect(route(before)).toBe("route=full");
  git("mv", "docs/page.mdx", "docs/see/new.mdx");
  const renamed = commit();
  expect(route(added)).toBe("route=docs");
  git("mv", "docs/see/new.mdx", "app.ts");
  const moved = commit();
  expect(route(renamed)).toBe("route=full");
  git("mv", "code.ts", "docs/see/code.mdx");
  const deleted = commit();
  expect(route(moved)).toBe("route=full");
  write("docs/see/home.mdx", "update");
  const updated = commit();
  expect(route(deleted)).toBe("route=docs");
  expect(route(moved)).toBe("route=full");
  symlinkSync("app.ts", join(cwd, "docs/link.mdx"));
  const linked = commit();
  expect(route(updated)).toBe("route=full");
  write("docs/see/exotic\nfile.mdx");
  const strange = commit();
  expect(route(linked)).toBe("route=full");
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  write(".github/workflows/ci.yml");
  write("docs/see/home.mdx", "updated");
  commit();
  expect(route(strange)).toBe("route=full");
});

it("scans MDX content without printing private lines or changing frozen image checks", ({ onTestFinished }) => {
  const { cwd, write } = repository(onTestFinished);
  const firstBlocked = readFileSync(scan, "utf8").match(/BLOCKED_PATTERNS = \[\s*"([^"]+)"/)[1];
  write("docs/see/home.mdx", firstBlocked);
  const result = spawnSync(process.execPath, [scan, "--include-mdx"], { cwd, encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("docs/see/home.mdx");
  expect(result.stderr).not.toContain(firstBlocked);
  expect(spawnSync(process.execPath, [scan], { cwd }).status).toBe(0);
});
