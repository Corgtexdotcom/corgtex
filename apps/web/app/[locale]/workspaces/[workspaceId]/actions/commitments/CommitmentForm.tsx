"use client";

import { startTransition, useActionState, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ReplyChoices } from "../../../../../../components/ReplyChoices";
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

type Props = {
  workspaceId: string;
  requestId: string;
  threadId?: string;
  version?: number;
  focused?: boolean;
  children?: ReactNode;
} & ({ kind: "REPLY"; owner: string } | { kind: "OFFER" | "DECLINE" | "WITHDRAW"; owner?: never });

export function CommitmentForm({ workspaceId, requestId, kind, owner, threadId, version, focused, children }: Props) {
  const t = useTranslations("commitments");
  const [state, action, pending] = useActionState<FormState, FormData>(submit, { status: "idle", requestId });
  const [choice, setChoice] = useState("");
  const [terms, setTerms] = useState("");
  const reload = state.status === "conflict" || state.status === "unavailable";
  const command = kind !== "REPLY" ? kind : choice === "other" ? "COUNTER" :
    choice === "ACCEPT" || choice === "DECLINE" ? choice : null;
  const locked = pending || reload || (kind === "REPLY" && state.status === "saved");
  const disabled = locked || !command || (command === "COUNTER" && !terms.trim());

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
        if (disabled) return;
        const data = new FormData(event.currentTarget);
        if (kind === "REPLY") {
          data.delete("reply");
          // Never include an unsent alternative when accepting or declining.
          if (command === "COUNTER") data.set("terms", terms);
          else data.delete("terms");
        }
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="requestId" value={state.requestId} />
      <input type="hidden" name="kind" value={command ?? ""} />
      {threadId && <input type="hidden" name="threadId" value={threadId} />}
      {version !== undefined && <input type="hidden" name="expectedVersion" value={version} />}
      {children}
      {kind === "REPLY" && <>
        <ReplyChoices label={t("yourReply")} name="reply"
          options={[
            { value: "ACCEPT", label: t("accept") },
            { value: "DECLINE", label: t("decline") },
          ]}
          otherLabel={t("other")} placeholder={t("newTerms")} otherName="terms"
          value={choice} text={terms} onSelect={setChoice} onText={setTerms}
          disabled={locked || state.status === "failed"} />
        <div role="status" className="nr-item-meta">
          {command === "ACCEPT" ? t("publish", { owner }) : command === "COUNTER" ? t("counterHint") :
            command === "DECLINE" ? t("declineHint") : null}
        </div>
      </>}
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
        <button type="submit" className={command === "WITHDRAW" || command === "DECLINE" ? "secondary" : undefined}
          disabled={disabled}>
          {pending ? t("saving") : command ? t(`submit.${command}`) : t("sendReply")}
        </button>
      </div>
    </form>
  );
}
