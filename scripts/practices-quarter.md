# Rehearse 90 days of work

This local check asks whether a member can still rely on a record after people, terms and deadlines change. It follows six different fictional organizations over the first quarter of 2027. Each run creates fresh workspaces with 785 members across 31 circles. A new volunteer joins during the exercise.

## Run

From the repository root, follow [the local database setup](practices-demo.md#set-up-once) through the migration step. Skip the browser installation and web server. Keep the worker stopped, including any delivery processes. Use a disposable PostgreSQL database with no real accounts or service credentials. The test can leave local records and queued events.

```sh
export NODE_ENV=test MODEL_PROVIDER=fake
export CORGTEX_COMMITMENTS=1 CORGTEX_PRACTICES=1 CORGTEX_MEMBER_HOME=1
node_modules/.bin/vitest run --project unit scripts/practices-quarter-checks.test.mjs
node_modules/.bin/tsx scripts/practices-quarter.ts
```

The runner refuses a database outside loopback or named anything other than `corgtex_test`. The clock advances without waiting. Each organization runs separately. The script uses the application’s real read and write paths for work and decisions. It changes membership directly in the fixture. Only practice time is synthetic. Action and commitment audit timestamps use the database clock. The scheduled due date and the simulated observation time determine whether work is late.

## What should happen

| Organization | Test of the working agreement |
| --- | --- |
| Startup | A €300 one-time limit rejects both €301 and a subscription. A change from €270 to €295 requires new advice. Compare €295 and €500 daily, including after expiry. |
| Consultancy | A private exchange publishes one Action despite a retry. A member sets its due date for day 26. The Team view shows it overdue on days 27–29. It closes on day 30. Withdrawing a later offer while a peer is away creates no work on their return. |
| Factory | Removing the claimant reopens the shift. Reinstatement leaves the old claim invalid. A second qualified member takes over. |
| Cooperative | An objection changes the pickup trial. Both delegates must reply again. Exactly four weeks after approval, the original time applies before the worker records expiry. |
| Repair club | A new volunteer cannot claim a shift under an earlier roster. After the club records a new roster the volunteer claims and releases a shift. A second volunteer takes it. |
| Federation | Five affirmative votes cannot replace the sixth response. Losing and reinstating a delegate requires review. A fresh ballot preserves a block and ends in a recorded decline. |

## Interpret the JSON

Success produces a single report with `ok` set to true and 540 organization-days checked. Five directories are compared daily to independent calendars. The consultancy checks private thread status daily and samples published work across its lifecycle. An active or fallback record-day counts one record on one date. Several records can coexist. The worker rehearsal checks only its own workspace each week and on day 90, then retries immediately to catch duplicate expiry receipts.

The report counts expected refusals separately from failures. A status of 1 indicates a failed run. Use the profile, simulated day, check and error code on standard error to locate the failed condition. Repeating the command creates a new cohort. Generated IDs and account details stay out of the report.

This is a deterministic correctness check. It measures neither human discovery nor concurrent capacity. It cannot establish whether a team will adopt the product. The simulation sends no reminders and makes no purchases.
