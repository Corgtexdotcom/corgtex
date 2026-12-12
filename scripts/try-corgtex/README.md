# Try Corgtex offline

Open **Try-Corgtex.html** in a current browser with JavaScript enabled. The single file contains the interface, fictional data and rules. No login, server or network connection is needed.

- Start as Bee. Suggest noon on Friday, continue as Ari and accept. Switch to Eli to check which work the team can see.
- Select the repair desk. Pass as Bee and take the shift as Eli. Only the volunteer covering the desk can release it.
- Try the €301 quote, then use €270. Continue as Bee to give advice and return to Ari to record an internal decision.
- Extend the collection window to address Eli’s objection. Give separate responses as Bee and Eli, start the trial and jump to expiry. Print the handoff to check what applies.
- Compare the council vote against another rule. The block survives the comparison. Reset the case to explore a different decision.

Every case has its own fictional clock. Switching members changes the perspective, not an authenticated session. Reset case starts the selected case again. Start over or reload to clear all changes. Printouts are fictional records.

## Limits

The four practice exercises bundle the same pure decision functions used by the server. The peer exchange is a simplified local illustration. Choices are scripted, and switching perspectives is intentionally unrestricted. This walkthrough cannot create real assignments, spend money, authenticate users, enforce privacy, send messages or save records. Use the [database-backed walkthrough](../practices-demo.md) for those application checks.

## Rebuild and verify

From the repository root, with dependencies installed and Chromium available to Playwright, run the following commands.

```sh
node scripts/try-corgtex/build.mjs
node_modules/.bin/tsc -p scripts/try-corgtex
node scripts/try-corgtex/smoke.mjs
```

Both scripts accept an optional first argument specifying the HTML file. The default is `.artifacts/Try-Corgtex.html`. Set `CHROMIUM_PATH` to a local Chromium executable when using a system installation.

The smoke test loads the generated HTML in memory, blocks and reports unexpected requests, checks all five cases at 1280 and 320 CSS pixels, and creates captures and a sample PDF under `.artifacts/try-corgtex/`. The checks use only fictional inputs.
