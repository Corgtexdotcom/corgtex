# GitHub protection

Keep the repository public for contributions. Restrict updates and merges to
`main` to `beepto-codex`, `puncar-dev`, and `Corgtex-builder`, including for
administrators. Verify the selected identity before GitHub writes.

Require an up-to-date branch, resolved conversations and the six checks below
from GitHub Actions.

- `Lint, Typecheck & Test`
- `Database Sync`
- `Build`
- `Docs Validation`
- `Secret Scan`
- `Client Data Scan`

Keep squash merging and GitHub auto-merge enabled. The owner can opt in per
routine PR. No merge queue or additional reviewer is required. Verify current
GitHub settings after any change. Preserve the check names and merge accounts.

`CI Required` summarizes the six engineering checks. `PR Policy` provides
separate feedback on descriptions, labels and the diff. Edits to PR details
refresh that job alone. Leave both summaries and retired checks out of branch
protection. GitHub does not enforce a hold label by itself. Disable auto-merge
and return the PR to draft before applying a hold.

Production release is separate. Follow [the delivery guide](../../AGENTS.md)
for standing authority and any current restrictions. Require the operator's
decision on the exact live plan, preserve protected environment checks and
verify web, worker and affected behavior before closing a runtime fix.
