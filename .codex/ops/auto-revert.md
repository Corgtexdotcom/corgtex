# Selfserve validation recovery

`auto-revert.yml` checks whether a failed explicit Production Validation run
applies to the release still serving Selfserve. It hands the evidence to the
operator. It never reverts source, dispatches a deployment or grants authority
to recover. A failed PR or scheduled health check cannot trigger a rollback.

1. Read the validation outcome, expected SHA and current serving SHA. If the
   proof is missing or the target changed, reconcile before taking action.
2. Keep a single writer. Inspect the managed lease, both roles and schema.
   If recovery is required, stop new releases and follow the retained V3
   recovery plan for the [shared host](../../docs/deploy/fleet-release-ops.mdx#shared-selfserve-database).
   Never use generic Fleet Release or a historical web-first rollout here.
3. For a forward fix, use a normal protected PR and the exact-target release
   process. Verify both roles and the affected behavior before closing the
   issue. Keep missing evidence visible.
