"use client";

import { startTransition, useActionState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { saveCommitment, type CommitmentResult } from "./actions";

type FormState = { requestId: string; status: "idle" | CommitmentResult["status"] };

async function submit(previous: FormState, data: FormData): Promise<FormState> {
  try {
    const result = await saveCommitment(data);
    return result.status === "saved" ? result : { ...previous, status: result.status };
  } catch {
    // An interrupted response may already have committed. Retain the request ID for a retry.
    return { ...previous, status: "failed" };
  }
}

export function CommitmentForm({
  workspaceId, requestId, kind, threadId, version, focused, children,
}: {
  workspaceId: string;
  requestId: string;
  kind: "OFFER" | "COUNTER" | "ACCEPT" | "DECLINE" | "WITHDRAW";
  threadId?: string;
  version?: number;
  focused?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations("commitments");
  const [state, action, pending] = useActionState<FormState, FormData>(submit, { status: "idle", requestId });
  const reload = state.status === "conflict" || state.status === "unavailable";

  return (
    <form
      key={state.requestId}
      className="stack min-w-0"
      data-kind={kind}
      aria-busy={pending}
      action={action}
      onSubmit={(event) => {
        // Preserve fields after failed submissions and clear them only on confirmed success.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="requestId" value={state.requestId} />
      <input type="hidden" name="kind" value={kind} />
      {threadId && <input type="hidden" name="threadId" value={threadId} />}
      {version !== undefined && <input type="hidden" name="expectedVersion" value={version} />}
      {children}
      {state.status === "saved" && <span role="status" className="form-message form-message-success">{t("saved")}</span>}
      {state.status !== "idle" && state.status !== "saved" && (
        <div role="alert" className="form-message form-message-error">
          {t(state.status)}{" "}
          {reload && <a href={focused && threadId ? `?thread=${encodeURIComponent(threadId)}` : `/workspaces/${encodeURIComponent(workspaceId)}/actions/commitments`}>
            {focused ? t("reloadOffer") : t("reload")}
          </a>}
        </div>
      )}
      <div>
        <button type="submit" className={kind === "WITHDRAW" || kind === "DECLINE" ? "secondary" : undefined} disabled={pending || reload}>
          {pending ? t("saving") : t(`submit.${kind}`)}
        </button>
      </div>
    </form>
  );
}
