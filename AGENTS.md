# Corgtex delivery guide

Build substantive, cohesive outcomes. Complete a useful feature or workflow in one
PR, including its integration and QA. Optimize for delivered value and elapsed time;
accept manageable, reversible risk and ordinary follow-up fixes.

## Own delivery

- One GPT-6 Astra owner plans, builds, integrates, fixes, and delivers the outcome.
  Make reasonable assumptions and act autonomously within the user's intent.
- Keep related work together. Split only when separate releases have a concrete
  operational benefit; file count, diff size, and internal stages are not reasons.
  Do not expand the requested outcome into unrelated work.
- Start new work in a clean branch/worktree from current `origin/main`. Preserve
  unrelated edits. Continue an existing task branch when that is the user's intent.
- Use a short PR description: outcome, acceptance, validation, and relevant risk.
  Scope is the intended behavior, not a file allowlist. Update the description to
  reflect what was built; no separate plan document or planner handoff is required.
- Use planning help only when it resolves a consequential uncertainty. Ordinary
  errors are part of implementation, not a reason for mandatory replanning or approval.
- Continue corrections while they produce progress. If the same approach fails
  without new evidence, change approach or seek focused help. Report a concrete
  blocker when an external dependency or user decision prevents further progress.
  Do not repeat unchanged checks, status polls, handoffs, or speculative hardening.
- Once acceptance and required CI pass, merge the PR with an authorized account.
  Do not ask again for routine edits, commits, pushes, PR updates, fixes, or merge.
  Ask only for new scope or authority: access changes, paid spend, external messages,
  unapproved irreversible production/data operations, or protection bypass.

## Validate the work

- The delivery owner validates the integrated outcome and fixes concrete issues in
  the same PR. A second agent or reviewer is optional, not a delivery gate.
- Focus validation on correctness, usability, integration, and realistic security
  and data risks. Recheck affected behavior after fixes and reuse unchanged evidence.
- Run focused tests during development. Add tests for meaningful uncovered behavior
  or regressions; existing coverage can be sufficient. A source edit does not require
  a matching test-file edit. Do not test trivial changes just to satisfy a checklist.
- Validate the integrated result once with applicable broader checks. Reuse hosted
  CI instead of duplicating it locally where it covers the same behavior. All required
  GitHub checks still apply. Expand checks only for new code, failures, or a specific
  unresolved concern. For incidents, reproduce the observed failing boundary early.
- Visible UI changes need evidence from the running application. API-only changes,
  tests, and nonvisual refactors do not need screenshots. The delivery owner checks that the proof covers the change.
  Keep captures in ignored `.artifacts/`; use `scripts/upload-build-artifacts.mjs` or
  CI artifacts, with private links for private content. Never commit generated proof.

## Commands and code map

- Dev: `npm run dev`; static checks: `npm run check`; unit: `npm run test:unit`.
- Integration: `npm run test:integration`; build: `env -u DATABASE_URL npm run build`.
- Policy/docs changes: relevant script tests, `node scripts/check-public-docs.mjs`,
  and `node scripts/check-private-boundary.mjs`; no local application build needed.
- `apps/web/`: Next.js App Router UI/routes; `apps/worker/`: background processing.
  `packages/domain/`: business logic; `packages/shared/`: env/db/types; `packages/workflows/`: jobs;
  `packages/knowledge/`: retrieval; `packages/models/`: gateways;
  `packages/agents/`: agent execution.
- Follow existing TypeScript, shared UI primitives, and tokenized styles. Use type
  imports, double quotes, semicolons, two-space indentation, and no emoji UI icons.
  Route handlers convert domain `AppError` with `handleRouteError()`.
- Optional helpers follow the global model routing; use them when they save time
  or add useful judgment. The owner integrates their output.

## Product and authority boundaries

- Authenticate webhook origins before writes. Workspace mutations require membership
  authorization; login alone is insufficient. Preserve tenant isolation.
- Cross-app routes use `OPTIONS` and CORS scoped to `NEXT_PUBLIC_SITE_URL`.
- Never expose or commit secrets, `.env` files, or private/client content. `docs/` is
  public documentation; keep private material and generated artifacts out of Git.
- Schema changes include migrations validated against a database. Never use
  `prisma db push`; do not run migrations when schema/migrations did not change.
  Builds stay database-independent. Preserve required `force-dynamic` boundaries.
  Startup migrations remain in `deploy/entrypoint.sh`.
- Before an authorized destructive action, verify its actual target and the relevant
  recovery/preconditions once. Production writes use the existing single-writer and
  release mechanisms; an instruction to implement is not a data-deletion permission.
- Claim a release only after the intended runtime/version and relevant smoke pass.
  Observation depth follows risk. Use existing rollback/recovery paths on failure.

## GitHub delivery

- Only `beepto-codex`, `puncar-dev`, and `Corgtex-builder` may merge to
  `main`. Verify the selected identity before GitHub writes. Public contributions
  through pull requests are welcome.
- Review the current diff during CI. For trusted, owner-controlled routine PRs,
  opt into GitHub squash auto-merge once acceptance is verified and holds are
  clear. Merge critical changes and external contributions manually after
  review. Always require green protected checks and resolved conversations.
- Disable auto-merge before new pushes or holds. Return held work to draft
  and respect `halt-agents` and `needs-replan`. An unchecked acceptance item
  is an advisory. Only the delivery owner can confirm the outcome.
- Puncar grants standing authorization to deploy Corgtex to Azure, including
  production, subject to current user restrictions. Keep the operator decision
  on the exact release plan and honor all protected environment gates. Track
  the merged SHA and target until the serving web and worker builds and affected
  behavior are verified. Follow the target's recovery workflow on failure.
- Follow **Delegated release reviews** in `docs/deploy/fleet-release-ops.mdx`.
  Under Puncar's standing delegation, handle routine Selfserve and site plan
  reviews without another confirmation. Prefer the automatic release after CI.
  For a manual gate, use the authorized `puncar-dev` session only for the
  eligible environment review. Verify `gh api user --jq .login` immediately
  before the write and check the signed-in account if using the browser.
  Keep builder work and independent PR review on their own identities.
  Stop on an identity mismatch. Never change reviewer rules to gain access.
- Risk tiers (`low`, `standard`, `high`, `critical`) guide QA depth, not PR size.
  Auth, migrations, deploy, and agent/CI policy are `critical`; state the reason in
  Scope. The executable protected-path list lives in `scripts/check-plan.mjs`.
- Keep PR metadata accurate. Recheck affected behavior when the head changes;
  do not repeat unrelated validation or require a separate approval.

See `.codex/review.md` for QA/review and `.github/pull_request_template.md` for the
short PR form. GitHub setup details live in `.codex/ops/github-setup.md`.
