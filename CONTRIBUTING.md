# Contributing to Corgtex

Corgtex accepts changes through protected pull requests. Start by reading
[`AGENTS.md`](AGENTS.md); it contains the repository's engineering invariants and
agent operating model.

## Prerequisites

- Node.js `>=22.22.0 <23` and npm `>=10` (see root `package.json` `engines` /
  `packageManager`)
- Docker with Compose, for local Postgres and integration tests
- A copy of `.env.example` as `.env` (never commit real `.env` files)

Full clone, database, Prisma, and process-startup steps are in
[Development setup](docs/contributing/development-setup.mdx).

## Local setup

```bash
git clone https://github.com/Corgtexdotcom/corgtex.git
cd corgtex
npm install
cp .env.example .env
docker compose up -d db
npm run prisma:generate
npm run prisma:migrate:deploy
npm run prisma:seed
npm run check
npm run test:unit
```

Apply committed migrations with `npm run prisma:migrate:deploy`. Do not use
`prisma db push` or `npm run prisma:push`.

`npm run dev` starts both `apps/web` (Next.js, typically `http://localhost:3000`)
and `apps/worker`. Use `npm run dev:web` or `npm run dev:worker` to run one
process. The marketing site is separate (`npm run dev:site`) and is not started
by `npm run dev`.

Use the targeted tests relevant to your change. Database-backed integration tests
run with `npm run test:integration`; the database-independent production build is
`env -u DATABASE_URL npm run build`. Policy and docs-only changes can use
`node scripts/check-public-docs.mjs` and `node scripts/check-private-boundary.mjs`.
See [Testing](docs/contributing/testing.mdx).

## Pull requests

- Start new work from current `origin/main` in a clean task branch/worktree.
- Default to one coherent PR for the complete outcome. Split only where each part is
  independently useful, safe, testable, deployable, and rollbackable.
- Use the [PR template](.github/pull_request_template.md) for the short contract:
  outcome, risk tier, behavior scope, acceptance, validation, and rollback.
- Keep the contract public-safe. Never include credentials, secrets, or customer-
  private facts.
- Update the PR body when real scope or acceptance changes; do not manufacture a
  separate planning handoff.
- Frontend changes need proof from the running application. Keep generated proof in
  ignored `.artifacts/` and link it through Corgtex Build Artifacts or a safe private
  fallback.

The owner reviews the diff while CI runs. A separate read-only check refreshes
PR details on edits and flags unchecked items as advice. Maintainers may enable
squash auto-merge for accepted routine work under their control. Critical changes
and external contributions get a manual merge after review. See [Agent delivery](docs/contributing/agent-pipeline.mdx) and
[Branching and pull requests](docs/contributing/pull-requests.mdx).

## Public documentation

`docs/` is public. Do not commit client/partner notes, handoffs, plans, screenshots,
recordings, generated QA, or Slack manifests. Keep private material in an approved
private system and generated output outside Git history.

## Code style

Use strict TypeScript, two-space indentation, double quotes, semicolons, `@/*` web
imports, and `@corgtex/*` package imports. Formatting and static rules are enforced
by `npm run check`.
