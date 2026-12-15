# Self-guided trial

`CORGTEX_TRY=1` on the marketing site enables the English exercise at `/try`, the identical HTML download at `/try?download=1` and an introduction on `/demo` and `/es/demo`. The official Hosting Images build sets this to `1`. Other builds default to disabled. Set it to `0` and restart the site to hide the introduction and return 404 on both exercise routes. Previously downloaded files still work. The existing work-email demo stays separate.

From the repository root, `npm run build:site` and `npm run dev:site` both generate the artifact before running Next.js. If the exercise changes during development, run `npm --workspace @corgtex/site run build:trial` again. See [the offline exercise](../../scripts/try-corgtex/README.md) for the decision logic and limitations.

The site serves a fixed file from its private build directory. It does not compile the exercise at request time. A missing artifact returns 503. The hosted exercise runs in a sandbox with no application session, analytics or external resources. The marketing introduction and the live demo retain the site's normal behavior. A direct link such as `/try#friday-review` opens the exercise without the marketing page. Existing links keep their original fragments. The fragment stays in the browser. Choices reset on reload.

The canonical public destination is `https://corgtex.com/try` when enabled. Both demo pages have one primary walkthrough link. The optional case menu and offline download are under the disclosure. A separately hosted review copy is independent of the official site.

The walkthrough follows a consulting team preparing Northstar’s CRM rollout. The launch plan and Friday review each offer two answers and space to type a different reply. Four more cases cover launch support, software spending, extended hours and rollout approval. Replies and reminders are simulated in this tab. No messages go out and no calendar events are created. The printable handoff includes the saved task update and accepted review terms. Use fictional text throughout.

The exercise embeds the site's Latin fonts from `scripts/try-corgtex/fonts` and includes the license in its output. The file permits embedded font data only. When refreshing the fonts, keep the license and attribution with the unmodified files.

## Check both states locally

Use Node 22, the repository dependencies and Playwright Chromium. Start the same production build on two loopback ports from the repository root.

```sh
npm run build:site
(cd apps/site && CORGTEX_TRY=1 exec node ../../node_modules/.bin/next start --hostname localhost --port 3176) &
TRIAL_PID=$!
(cd apps/site && CORGTEX_TRY=0 exec node ../../node_modules/.bin/next start --hostname localhost --port 3177) &
ORIGINAL_PID=$!
```

After both servers are ready, use the same terminal. Set `CHROMIUM_PATH` if using a system Chromium installation.

```sh
node scripts/try-site-test.mjs
kill "$TRIAL_PID" "$ORIGINAL_PID"
```

The test checks localized desktop and phone entry points, the original live demo destinations, each direct link, download contents, reset behavior and isolation. It runs all six cases under the hosted sandbox, including an editable reply, task update and quote entry by button and keyboard. It saves screenshots under `.artifacts/try-site/` and blocks outbound browser requests.
