# Try Corgtex offline

Open **Try-Corgtex.html** in a current browser with JavaScript enabled. The single file contains the interface, fictional data and rules. No login, server or network connection is needed. Each case shows a next step and explains the result of your choice.

## Work through a task

Start with **Repair plan** as Bee. Try **Best room?**, **Step-free?** or **Quick call?** under the draft. You can edit each suggestion or choose **Write my own**. Switching keeps your edits. **Ask Ari** shows a scripted example reply based on your choice. No message or calendar invitation leaves this tab.

To try an incomplete answer, choose **Step-free?** and then **Ask Ari**. Ari confirms that the lobby has a ramp. The draft now asks only whether both benches fit. Edit the follow-up and choose **Ask Ari** again. The example reply confirms where the benches fit and the card prepares a plan for review. An existing update or a draft you edited takes precedence.

Compare Ari’s example reply with the proposed team note and edit it in place. **Ask a follow-up** lets you check the layout or setup time. You can also choose **Update task** directly to write your own plan. **Save update** leaves the task open. Edit it again or ask another question in **Details & options**. Choose **Mark done** when the team can use the plan. **Reopen task** keeps the saved note. Only the latest saved note goes into the printed handoff.

## Decide what comes next

Open **Later** on any unfinished card. These choices only change your queue.

- **Prioritize** brings the card ahead of regular work. It stays a priority while you work on it. **Remove priority** restores its usual position.
- **Skip for now** shows another card first. Skipped cards return after other ready work.
- **Remind me in 2 days** sets the card aside. In **Later**, choose **Advance 2 days** to bring all due reminders back. This moves the demo queue clock only. It sends no notifications.
- **Move to backlog** keeps a card out of the rotation until you choose **Bring back** in **Later** or work on it directly.

**Undo** reverses the latest queue change. Setting a card aside keeps drafts, saves no decision and never increases the completion count. If nothing is ready, choose **Review later** or use the open list to bring a card back.

## Find your way around

Choose a case in the top menu or follow the prompts in order. The page takes you to the person who can make the next decision. The team record shows the effect of each choice. Open **Details & options** to see the agreement, history, alternate rules where applicable, print and reset controls.

Append the fragment to the file location to open a case directly, for example `Try-Corgtex.html#repair-desk`. Back and Forward switch cases while the page stays open. The link identifies just the starting exercise. It contains no decisions or member details.

| Fragment | What to try |
|---|---|
| `#repair-plan` | Ask Ari which room has step-free access. Write a plan, edit the note and decide when the task is done. |
| `#friday-review` | As Bee, suggest noon on Friday. Watch the calendar as Ari accepts or declines. **Other replies** shows alternate responses. The sender can also withdraw the offer in **Details & options**. |
| `#repair-desk` | Pass as Bee, then volunteer as Eli. Only the volunteer covering the desk can release the shift. Try a release and check who is responsible now. |
| `#team-calendar` | Test €301, then submit €270 once. Continue as Bee to give advice and return to Ari to decide. Changing the quote requires a fresh response. |
| `#collection-hours` | Resolve the bus objection. Give separate responses as Bee and Eli, start the trial and jump to expiry or end it early. Check the fallback. |
| `#tool-library` | Compare the council vote under another rule. Record the result under the adopted rule. Reset the case to explore a different decision. |

You can skip ahead and return to unfinished cases. Simply visiting a case or letting an untouched case expire earns no progress. Once all six have outcomes, open **View team handoff** to review and print the shared results. Revisiting a case shows the current record. Resetting that case clears its result and reopens the exercise.

Every case has its own fictional clock. **Start over**, **Try a new week** or reloading clears all changes. Progress stays in memory for this tab. The demo sends no analytics and writes no cookies or browser storage.

## Limits

The four practice exercises bundle the same pure decision functions used by the server. The peer exchange is a simplified local illustration. Everyone using the exercise can see the scripted conversation under **Details & options**. Only the shared work appears in the calendar and printed handoff. This walkthrough cannot create real assignments, spend money, authenticate users, enforce privacy, send messages or save records. Use the [database-backed walkthrough](../practices-demo.md) for those application checks.

## Rebuild and verify

From the repository root, with dependencies installed and Chromium available to Playwright, run the following commands.

```sh
node scripts/try-corgtex/build.mjs
node_modules/.bin/tsc -p scripts/try-corgtex
node scripts/try-corgtex/smoke.mjs
```

Both scripts accept an optional first argument specifying the HTML file. The default is `.artifacts/Try-Corgtex.html`. Set `CHROMIUM_PATH` to a local Chromium executable when using a system installation.

The smoke test loads the generated HTML in memory, blocks and reports unexpected requests, checks all six cases at 1280, 390 and 320 CSS pixels, and creates captures plus sample trial and weekly handoff PDFs under `.artifacts/try-corgtex/`. It exercises partial replies, keyboard navigation, draft edits, queue order, reminders, undo, direct links, alternate outcomes, progress, privacy, reset and restart using fictional inputs.
