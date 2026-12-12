# Replaying a peer commitment

Use an isolated checkout with Node 22, Docker Compose and a disposable local PostgreSQL database. No worker or delivery credentials are needed. The web feature is disabled unless the server sets `CORGTEX_COMMITMENTS=1`. Run the database migrations before enabling the flag. Turning the flag off hides the workflow. Published Actions stay visible under the normal workspace rules.

## Database replay

Run these commands from the repository root with an unused test port. Do not use a populated development or production database. Some neighboring integration suites clear their test tables.

```sh
npm ci
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5433/corgtex_test?schema=public'
export MODEL_PROVIDER=fake
export NEXT_TELEMETRY_DISABLED=1
export CORGTEX_COMMITMENTS=1
export APP_URL=http://127.0.0.1:3174
export ENCRYPTION_KEY="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
docker compose -p corgtex-commitments -f docker-compose.test.yml up -d --wait
npm run prisma:generate
npm run prisma:migrate:deploy
node_modules/.bin/vitest run --project integration packages/domain/src/commitments.integration.test.ts
```

Each cohort gets new IDs. Six profiles contain 5, 20, 100, 500, 40 and 120 fictional people. They replay one shared case in 31 circles. Further tests isolate conflicts, membership, retries and pagination. Profiles describe organizational practices. They do not implement spending limits, voting rules, shift qualifications or delegated mandates.

## Browser replay

Use the same exported environment for both commands. Start the web app in the background or a second terminal. Leave `NODE_ENV=test` scoped to the smoke command. Use a locally installed Chromium via `CHROMIUM_PATH` or install the matching Playwright browser first.

```sh
(cd apps/web && node ../../node_modules/.bin/next dev --hostname 127.0.0.1 --port 3174)
# Once the server is ready, in a second shell with the same environment:
NODE_ENV=test CHROMIUM_PATH=/usr/bin/chromium node_modules/.bin/tsx scripts/commitments-local-smoke.ts
```

The browser replay creates its own studio, marks onboarding complete and uses three local sessions. It exercises the Actions entry point, private offer, counteroffer, stale withdrawal, acceptance, workspace list, normal Action detail, Spanish display, later edits and a departure. It writes fictional screenshots under `.artifacts/commitments/`. The script closes the sessions at the end. It does not remove database rows. Stop the web process and run `docker compose -p corgtex-commitments -f docker-compose.test.yml stop` when done.

## Meaning of acceptance

The person offering help owns the work. A counteroffer revises the terms and returns the choice to the other person. Only acceptance publishes an Action. A decline or withdrawal creates no work. A member cannot accept their own latest revision. Existing Actions stay in force.

The agreed version is a snapshot. The linked Action follows normal collaborative editing and lifecycle rules. Its detail page flags material changes or a missing owner without showing private negotiations. Textual dates and times are not scheduling constraints. The workflow sends no new offer notifications. Participants need to visit Commitments to see updates.

## Additional organization practices

The [four-account walkthrough](../../../../scripts/practices-demo.md) uses the same fixture factory. It adds eligible volunteers, delegated spending decisions, time-limited consent and multi-rule ballots. It includes the browser replay and a local backup and restore exercise.
