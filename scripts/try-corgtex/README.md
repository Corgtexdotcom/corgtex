# Try Corgtex offline

Open **Try-Corgtex.html** in a current browser with JavaScript enabled. The single file contains the interface, fictional data and rules. No login, server or network connection is needed. Each case shows a next step and explains the result of your choice.

## Work through a task

Follow Fieldnote Studio through a launch for Northstar. Start with **Launch plan** as Bee. The card offers two editable questions for Ari. Select either one or type directly into **Other**. Switching keeps your edits. Only **Ask Ari** sends the selected draft to the simulation. Replies are scripted for each path, including a fixed example for **Other**.

Try asking for the 14:00 UTC review. Ari confirms the backup but is waiting for client approval. The next question asks about that missing approval. Choose **Ask Ari** again and check the suggested task update against the answer. A saved or edited note takes precedence over a new suggestion.

**Ask a follow-up** reopens the reply choices. You can also use **Update task** to write your plan directly. **Save update** leaves the task open. Choose **Mark done** when the team can use the plan. **Reopen task** keeps the saved note. Only the latest saved note goes into the printed handoff.

## Negotiate a review time

Open **Friday review**. Finance delivers the final numbers at 11:30 UTC. Move the review to 12:00–14:00 UTC, accept Ari’s original 10:00–12:00 UTC slot or type a proposal into **Other**. Try “Friday at 15:45 UTC with the account leads”. **Propose change** shows Ari your exact wording. As Ari, accept, decline or write a counteroffer. Only accepted wording enters the team handoff. The Wednesday handoff stays unchanged throughout. No message or calendar invitation leaves this tab.

## Decide what comes next

Use the four icons at the top of an active card. In order, they skip, set a reminder, move to backlog and toggle priority. The changes affect only your queue.

- **Prioritize** brings the card ahead of regular work. It stays a priority while you work on it. **Remove priority** restores its usual position.
- **Skip for now** shows another card first. Skipped cards return after other ready work.
- **Remind me in 2 days** sets the card aside. In **Details & options**, choose **Advance 2 days** to bring all due reminders back. This moves the demo queue clock only. It sends no notifications.
- **Move to backlog** keeps a card out of the rotation until you choose **Bring back** in **Details & options** or work on it directly.

**Undo** reverses the latest queue change. Setting a card aside keeps drafts, saves no decision and never increases the completion count. If nothing is ready, choose **Review later** or use the open list to bring a card back.

## Find your way around

Choose a case in the top menu or follow the prompts in order. The page takes you to the person who can make the next decision. The team record shows the effect of each choice. Open **Details & options** to see the agreement, history, alternate rules where applicable, print and reset controls.

Append the fragment to the file location to open a case directly, for example `Try-Corgtex.html#friday-review`. Back and Forward switch cases while the page stays open. The link identifies just the starting exercise. It contains no decisions or member details.

| Fragment | What to try |
|---|---|
| `#repair-plan` | Check the CRM backup and client signoff. Save and revise a launch plan. |
| `#friday-review` | Choose a Friday slot or propose another. Take the other participant’s turn and check the team record. |
| `#repair-desk` | Pass as Bee, then take Northstar’s support shift as Eli. Only Eli can release it. |
| `#team-calendar` | Test a €301 quote for scheduling software, then submit €270 once. Give advice as Bee and decide as Ari. Changing the quote requires fresh advice. |
| `#collection-hours` | Resolve the support coverage gap. Consent as Bee and Eli, start the trial and check the fallback after expiry. |
| `#tool-library` | Compare voting rules. Verify the billing export or keep the block, then record the CRM pilot decision under the adopted rule. |

You can skip ahead and return to unfinished cases. Simply visiting a case or letting an untouched case expire earns no progress. Once all six have outcomes, open **View team handoff** to review and print the shared results. Revisiting a case shows the current record. Resetting that case clears its result and reopens the exercise.

Every case has its own fictional clock. **Start over**, **Try a new week** or reloading clears all changes. Progress stays in memory for this tab. The demo sends no analytics and writes no cookies or browser storage.

## Limits

The four practice exercises bundle the same pure decision functions used by the server. The peer exchange is a simplified local illustration. Everyone using the exercise can see the scripted conversation under **Details & options**. Only shared work appears in the team record and printed handoff. This walkthrough cannot create real assignments, spend money, authenticate users, enforce privacy, send messages or save records. Use the [database-backed walkthrough](../practices-demo.md) for those application checks.

## Rebuild and verify

From the repository root, with dependencies installed and Chromium available to Playwright, run the following commands.

```sh
node scripts/try-corgtex/build.mjs
node_modules/.bin/tsc -p scripts/try-corgtex
node scripts/try-corgtex/smoke.mjs
```

Both scripts accept an optional first argument specifying the HTML file. The default is `.artifacts/Try-Corgtex.html`. Set `CHROMIUM_PATH` to a local Chromium executable when using a system installation.

The smoke test loads the generated HTML in memory, blocks and reports unexpected requests, checks all six cases at 1280, 390 and 320 CSS pixels, and creates captures plus sample trial and weekly handoff PDFs under `.artifacts/try-corgtex/`. It exercises partial replies, keyboard navigation, draft edits, queue order, reminders, undo, direct links, alternate outcomes, progress, privacy, reset and restart using fictional inputs.
