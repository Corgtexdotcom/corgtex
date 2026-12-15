# Run a local Corgtex studio

Launch a fictional team of 20 people and four signed-in Chromium windows. Each run gives you a fresh team, a pending counteroffer, a volunteer shift, a spending decision, an expired trial and a blocked vote. The walkthrough works without any customer data, meeting recordings, paid model calls or messages to other people.

For a short exercise without a database, see [Try Corgtex offline](try-corgtex/README.md). The local studio below checks real permissions, persistence and handoffs.

## Set up once

Use Node 22.22, Docker and a clean checkout without service credentials. Run from the repository root. Keep the worker stopped. The following example starts a dedicated local database on port 5437. Keep this terminal for the rest of the walkthrough.

```sh
npm ci
node_modules/.bin/playwright install chromium
export POSTGRES_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5437/corgtex_test?schema=public"
export ENCRYPTION_KEY="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export CORGTEX_COMMITMENTS=1 CORGTEX_PRACTICES=1 CORGTEX_MEMBER_HOME=1 NEXT_TELEMETRY_DISABLED=1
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

## Start with a single member

Once the server reports ready, run the following command against the local app.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-start.ts --built
```

For a production build, replace the development server command above with `(cd apps/web && env -u DATABASE_URL ../../node_modules/.bin/next build && exec node ../../node_modules/.bin/next start --hostname 127.0.0.1 --port 3174) &` before setting `WEB_PID`. Keep the same flags and database for the running server.

The check starts with an authenticated founder in a new fictional workspace. It skips the tour, publishes one shared task and checks the owner, notes and deadline. It activates a fictional colleague without sending an invitation. The colleague opens Team on a 320-pixel Spanish screen. The founder opens a shift and a spending decision. In a separate workspace a member compares two proposed prices against one record. The browser checks that the comparison sends only the original search and page to the server. Screenshots go to `.artifacts/first-week/`. Timings measure the script on this machine. Signup and human completion time are outside this check.

## Check login and logout

Run this against the local production build with the test settings above. The app and `APP_URL` must use the same loopback port, either 3174 or 3175.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/login-focus-local-smoke.ts
```

Chromium submits a wrong password and then signs in through the actual form, using fresh fictional accounts on an English desktop and a Spanish phone. It reloads the workspace, opens Focus from Today and Actions, exercises the queue icons and checks that signing out blocks a protected link. After another login, it signs out through the API. Both exits must remove the browser cookie and revoke the server session. Screenshots go to `.artifacts/release-auth/`.

The check also returns to an open Focus tab after sign-out and tries the Back button. Append `--reuse` to exercise 30 full navigations through Today, Team and Focus in each signed-in tab. The check records browser errors even when React recovers and the task appears.

## Work through assigned tasks

With the local database and app above, open **Today** or **Actions** and select **Focus on my tasks**. A task without instructions opens with two editable replies. Select a question or a call proposal, or type directly into **Other**. Confirm to post just the selected reply to the team discussion. A call proposal leaves scheduling to the participants. If the card opens on a checklist step, reminder or task note, **Reply** opens the same choices. **More task actions** (the three dots) includes editing and completion.

Your own draft follows an unchanged task when you switch steps, skip or browse the queue in the same pass. Leaving Focus, reloading, submitting or changing the task clears that task’s draft. Drafts are kept in memory only.

When a task names a dependency such as “Waiting for the client signoff,” Focus recommends a specific question. After you post a question it can offer a two-day reminder, if the deadline allows. A recent confirmation such as “Confirmed: Use the finance export for billing.” can supply an editable note. **Save to task** appends it to the existing notes without replying or closing the task. Focus checks the visible discussion again before posting, saving that note or setting a reminder. New replies can make the earlier draft stale.

On tasks with a checklist, **Check off step** marks only the next visible item. The task stays open even when its checklist is complete. Use the full task to review or reorder steps.

On eligible tasks **Prepare next step** asks the configured model for one missing detail or a concrete instruction from the saved title and notes. This uses the workspace's model budget. The suggestion shows its source and provides an editable question or proposed update. **Dismiss** restores your original wording. Only **Post question** or **Post update** shares it. Focus handles checklist and discussion context locally. It keeps both out of model requests. The local fake model keeps the option hidden. The browser test simulates availability and the model selection.

The icons above the task title change only your queue. Skip lasts for this pass. The clock brings the task back to Focus in 48 hours, without sending email or push notifications. The archive box moves it to your backlog. The star toggles priority. Reminders, backlog choices and priorities follow you across devices. Open **Queue** to restore a task early with its clock or archive icon. Changes to the task or membership can reset your saved position. Team deadlines stay unchanged.

Run this check against the production build of the local test app. Omit `--built` for the development server.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-focus.ts --built
```

The check opens two sessions for one member and uses fictional assignments. It verifies replies, reminders, draft recovery, partial progress, changed answers and completion against the database, with captures in `.artifacts/task-focus/`.

## Check six organizations

For changes across a quarter, including a departure, a new volunteer and an overdue task, see [Rehearse 90 days of work](practices-quarter.md).

With the test database migrated and all three feature flags enabled, run the following command. It does not require a web server, browser or worker.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-organizations.ts
```

Each run adds six fictional workspaces with 785 total member records in 31 circles. The checks use the actual Today and Team read paths. The studio declines a counteroffer. The startup needs advice on a one-time purchase. A trained volunteer leaves the factory roster. A cooperative revises a trial after an objection and reaches its deadline. A club volunteer passes and another releases a shift. In a federation, the sixth delegate blocks a decision after five yes votes. The script prints each profile, member count, circle count and outcome. A failed assertion exits unsuccessfully. The members are seeded records. This is a correctness exercise with sequential reads.

At ten checkpoints the script compares **Find a practice** with the original board for a participant and an uninvolved member. It checks match counts, current status, the source record and the personal prompt. The consultancy has only a private offer. A search for its proposed day must return zero matches for both readers.

To test a larger archive on the same isolated database, run the next command.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-archive.ts
```

This creates a separate cooperative with 500 members. Two shifts are recorded through the domain and 498 are copied into test data. Two readers search all 500 records and compare three pages of 25 total matches. They repeat the search after the claimant loses access. The times include both readers and six domain queries per round. They exclude the browser and network. The membership change happens between rounds.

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

## Verify Today, Team and downloads

Run a separate walkthrough against the optimized server. Each command seeds its own fictional workspace. Do not combine `--replay` and `--member-day`.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-demo.ts --built --member-day --measure
```

Drop `--measure` to skip timings. Omit `--built` on a development server. This walkthrough opens a private proposal by keyboard, checks access as two outsiders to the conversation and accepts the counteroffer. It verifies that an older Team page refuses to print until refreshed. On a phone, a volunteer passes and then reconsiders. Another member verifies coverage. Finally the script checks that the application rejects a stale download and exports a single authorized record in English JSON and Spanish text. Screen captures, two PDFs, both exports and optional timings go to `.artifacts/member-day`. Timing waits for both open Actions and the blocked ballot on a hydrated page plus one animation frame.

The server flag `CORGTEX_MEMBER_HOME=1` enables Today and Team for eligible members who can read Actions. The Azure Selfserve web app defaults to `CORGTEX_MEMBER_HOME=1` and `CORGTEX_COMMITMENTS=1` when its container name and configured origin both match production. Other deployments remain opt-in. Set the respective switch to `0` and restart to turn a feature off. The existing Actions page, work records and direct links to enabled practices and commitments remain available. Team is specific to the viewer's permissions. Print only for an appropriate audience. A printout shows the current page and can go stale. Private negotiations are excluded from Team. Downloaded records may contain sensitive free text and no longer have live access controls.

Use **Print handoff** on Team or an individual practice. The button rechecks access and the latest revision before showing the print dialog. Opening the browser's print dialog directly gives instructions only. Both replay scripts check the print layout before, during and after a verified print attempt.

## Verify practice search and changes in membership

Choose **Find a practice** on Today, Team or How we work. The search covers the current title, terms, source and fallback of each practice, including ended cases. It matches all the words you supply without requiring the same capitalization or accents. Search results do not draw on earlier drafts, participant names, private commitments or replies. Open a record to check the original evidence.

The opt-in search requires both `CORGTEX_MEMBER_HOME=1` and `CORGTEX_PRACTICES=1`. The application checks a direct member’s access to Actions and refreshes on focus and at a matching deadline. Searches are submitted as JSON to keep words out of URLs. A failed read hides the results until a successful retry. The ordering confers no precedence. If active records appear to disagree, compare their sources and ask the leads to resolve the difference.

Run this separate test with the optimized studio. Omit `--built` for a development build. It creates a fresh synthetic workspace and changes membership only there.

```sh
NODE_ENV=test node_modules/.bin/tsx scripts/practices-demo.ts --built --find
```

The test checks an expired collection trial, the budget and ballot rules, two overlapping assignments, a Spanish phone view, a failed refresh, revoked access and the transition back to a fallback. It also closes a paused counteroffer and confirms that rejoining does not create work. An unclosed offer can resume when both participants return. The captures are under `.artifacts/finder`.

When a profile has no display name, the new pages link to the existing user settings. Choose a name and save it before returning to the page. The script exercises this step on a fictional account. Existing eligibility rules for Actions and approvals stay in effect.

The last step opens 13 market shifts and claims the only shift on the second search page. On the next page request the updated search starts again at page one, with the claimed shift first. Both pages together must contain 13 distinct shifts. On the administrator's board, an unrelated unsent draft survives a failed connection, a retry and the volunteer's change. The board hides its controls during a failed read and drops the old forms when the viewer or access changes. Drafts live only in the open page. Navigating away or reloading can discard them.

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

To test original links, stop the web process and restart the optimized server with `DATABASE_URL="$RESTORE_URL"`. Use the same URL for the verification script with `--web`. Restart with `CORGTEX_MEMBER_HOME=0`, `CORGTEX_COMMITMENTS=0` and `CORGTEX_PRACTICES=0` and run the verification with `--disabled`. The new links should disappear, the practices API should close, and accepted work should remain. Disable the practice flag on workers too. No table needs to be dropped. Existing list and notification fixes remain enabled.

Stop the copy when finished with `docker stop "$COPY_DB"`.

## Finish

After closing the demo, stop only the processes started by this guide. The database stays on disk.

```sh
kill "$WEB_PID"
docker stop "$DEMO_DB"
```
