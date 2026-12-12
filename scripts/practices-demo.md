# Run a local Corgtex studio

Launch a fictional team of 20 people and four signed-in Chromium windows. Each run gives you a fresh team, a pending counteroffer, a volunteer shift, a spending decision, an expired trial and a blocked vote. The walkthrough works without any customer data, meeting recordings, paid model calls or messages to other people.

## Set up once

Use Node 22.22, Docker and a clean checkout without service credentials. Run from the repository root. Keep the worker stopped. The following example starts a dedicated local database on port 5437. Keep this terminal for the rest of the walkthrough.

```sh
npm ci
node_modules/.bin/playwright install chromium
export POSTGRES_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5437/corgtex_test?schema=public"
export ENCRYPTION_KEY="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export CORGTEX_COMMITMENTS=1 CORGTEX_PRACTICES=1 NEXT_TELEMETRY_DISABLED=1
export APP_URL=http://127.0.0.1:3174 MODEL_PROVIDER=fake
DEMO_DB="$(docker run --detach --publish 127.0.0.1:5437:5432 --env POSTGRES_PASSWORD --env POSTGRES_DB=corgtex_test pgvector/pgvector:pg16)"
docker exec "$DEMO_DB" pg_isready -h 127.0.0.1 -U postgres -d corgtex_test
```

Wait for `pg_isready` to report that PostgreSQL is accepting connections. Repeat the last command if the database is still starting. If you already have Chromium, you can skip the browser installation and set `CHROMIUM_PATH` to the local executable.

```sh
npm run prisma:generate
npm run prisma:migrate:deploy
(cd apps/web && exec node ../../node_modules/.bin/next dev --hostname 127.0.0.1 --port 3174) &
WEB_PID=$!
```

## Start or reset

Wait until Next.js reports ready. The first visit may take time to compile. Run the following command in the same terminal.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-demo.ts
```

To verify the cases without opening visible windows, append `--headless`. This mode exits after checking the database state and opening the actual pages. The script refuses to seed outside the local `corgtex_test` database. It uses separate browser contexts and blocks browser requests to other origins. Temporary sessions expire in 30 minutes or when the script closes normally. The script prints the role names and links for use inside those windows. No login credentials are needed.

To start over, close Chromium or press Ctrl+C in the terminal running the script. Run the command again. Existing workspaces remain available for database inspection. Each reset adds a fresh workspace and 20 fictional people. The demo uses the next Wednesday, Friday and Saturday in UTC. The consent trial has already ended.

## Walk through as four people

1. **Ari Alder, lead.** Start with the Wednesday handoff. Open Commitments. The proposal review moved from Friday 10:00–12:00 to 12:00–14:00 UTC in a counteroffer. It creates no work until Ari accepts. Accept it, then open the workspace Actions list. Wednesday and Friday should both appear. Try declining in a fresh run and check that Wednesday remains alone.
2. **Bee Alder, reviewer.** The phone-sized window shows the repair desk. Pass on the session. It stays open. Claim the shift, then release it. Reload another window to see the result.
3. **Eli Alder, access delegate.** Check the expired pickup trial. Find the 17:45 bus objection, the revised 17:00–18:30 window and both delegates’ replies. The fallback restores the regular 17:00 collection. The trial never becomes permanent.
4. **Teo Alder, administrator.** Open the library ballot. Five members responded. Three said yes, one abstained and one blocked the room over accessibility. Compare the result with a majority rule. The block must remain visible and the comparison must require review. The saved rule stays unchanged.
5. **Ari and Bee.** Use the scheduling tool link in Ari’s window. Try €301 and a recurring charge. Both exceed the mandate. Submit €270 as a one-time cost with a quote reference. Open the same link in Bee’s window and add advice. Reload Ari’s window and record a decision with a reason. This records an internal decision only. It never places an order.

## Run the automated walkthrough

For a development server, use this command in the same terminal after setup.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-demo.ts --replay
```

To measure a production-mode build, keep the test database and stop the development web server first. Build with the database disconnected. Keep the session secret local.

```sh
kill "$WEB_PID"
export SESSION_COOKIE_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
env -u DATABASE_URL NODE_OPTIONS=--max-old-space-size=8200 npm --workspace @corgtex/web run build
(cd apps/web && exec node ../../node_modules/.bin/next start --hostname 127.0.0.1 --port 3174) &
WEB_PID=$!
```

After the server is ready, run the replay against the optimized build.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-demo.ts --built --replay --measure
```

The headless replay uses real pages and API handlers. It checks authorization, stale revisions, concurrent retries, conflicting quotes, explicit responses, a revised trial, an early stop and a stale print request. It invokes the worker's expiry routine in isolation. A stopped or expired trial cannot be extended by leaving a tab open.

The ignored directory `.artifacts/practices` holds the latest screenshots, an A4 handoff, the replay identifiers and form request counts. The optional measurement runs one warm-up and 100 sequential browser navigations per page. The handoff waits for the hydrated record containing the objection. Actions waits for the two expected titles to be visible. Both include an animation frame. Browser routing blocks other origins and disables the normal HTTP cache. Timing is for a local, single-reader fixture. The script reports failures separately and exits unsuccessfully if a navigation failed.

## Verify a restored copy

Run immediately after a successful replay. Keep the IDs from that replay and perform the comparison before any live deadline in the fixture passes. Use only the dedicated fictional database from this guide. The copy must be empty. The following commands need Bash with pipefail support.

```sh
set -o pipefail
export RESTORE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5438/corgtex_test?schema=public"
COPY_DB="$(docker run --detach --publish 127.0.0.1:5438:5432 --env POSTGRES_PASSWORD --env POSTGRES_DB=corgtex_test pgvector/pgvector:pg16)"
docker exec "$COPY_DB" pg_isready -h 127.0.0.1 -U postgres -d corgtex_test
```

Wait for the copy to accept connections. Stream a backup to this new database only.

```sh
docker exec "$DEMO_DB" pg_dump -U postgres --no-owner --no-privileges -Fc corgtex_test | \
  docker exec -i "$COPY_DB" pg_restore -U postgres --no-owner --no-privileges --exit-on-error -d corgtex_test
NODE_ENV=test node_modules/.bin/tsx scripts/practices-verify-restore.ts
DATABASE_URL="$RESTORE_URL" NODE_ENV=test node_modules/.bin/tsx scripts/practices-verify-restore.ts
```

The two SHA-256 values should match. This covers the five shared histories, member directory, private negotiation and two open Actions as visible to the intended actors. The script also checks that test sessions ended and re-running expiry produces zero receipts. It does not hash the entire database.

To test original links, stop the web process and restart the optimized server with `DATABASE_URL="$RESTORE_URL"`. Use the same URL for the verification script with `--web`. Restart with both `CORGTEX_COMMITMENTS=0` and `CORGTEX_PRACTICES=0` and run the verification with `--disabled`. The new links should disappear, the practices API should close, and accepted work should remain. Disable the practice flag on workers too. No table needs to be dropped. The flags control the two new workflows. Existing list and notification fixes remain enabled.

Stop the copy when finished with `docker stop "$COPY_DB"`.

## Finish

After closing the demo, stop only the processes started by this guide. The database stays on disk.

```sh
kill "$WEB_PID"
docker stop "$DEMO_DB"
```
