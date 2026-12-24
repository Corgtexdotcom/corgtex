"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ReplyChoices } from "../../../../../../components/ReplyChoices";
import { saveCommitment, type CommitmentReceipt, type CommitmentResult } from "./actions";

type FormState = { requestId: string; status: "idle" | CommitmentResult["status"]; retry?: FormData };

const Report = createContext<((receipt: CommitmentReceipt | null) => void) | null>(null);
const offerHref = (id: string) => `?thread=${encodeURIComponent(id)}`;

// The saved row can move to another page. Keep confirmation outside the versioned forms.
export function CommitmentInbox({ actionsHref, children }: { actionsHref: string; children: ReactNode }) {
  const t = useTranslations("commitments");
  const [receipt, report] = useState<CommitmentReceipt | null>(null);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // Restore keyboard position when the submitted form disappeared, without interrupting another draft.
    if (receipt && document.activeElement === document.body) {
      link.current?.focus({ preventScroll: true });
      link.current?.scrollIntoView({ block: "center" });
    }
  }, [receipt]);

  return (
    <Report.Provider value={report}>
      <div role="status" aria-atomic="true">
        {receipt && (
          <div data-commitment-receipt="" className="form-message form-message-success" style={{ overflowWrap: "anywhere" }}>
            <strong>{t(`receipt.${receipt.kind}`, {
              version: receipt.kind === "OFFER" || receipt.kind === "COUNTER" ? receipt.version : receipt.version - 1,
            })}</strong> · {receipt.title}
            <div className="actions-inline">
              <a ref={link} className="nr-link" href={offerHref(receipt.threadId)}>{t("viewOffer")}</a>
              {receipt.actionId && (
                <a className="nr-link" href={`${actionsHref}/${encodeURIComponent(receipt.actionId)}`}>{t("viewAgreement")}</a>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="ws-section grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,1.6fr)]" style={{ display: "grid" }}>
        {children}
      </div>
    </Report.Provider>
  );
}

type Props = {
  workspaceId: string;
  memberId: string;
  requestId: string;
  threadId?: string;
  version?: number;
  children?: ReactNode;
} & ({ kind: "REPLY"; owner: string } | { kind: "OFFER" | "DECLINE" | "WITHDRAW"; owner?: never });

export function CommitmentForm({ workspaceId, memberId, requestId, kind, owner, threadId, version, children }: Props) {
  const t = useTranslations("commitments");
  const report = useContext(Report);
  const [state, action, pending] = useActionState<FormState, FormData>(async (previous, data) => {
    const attempt = previous.retry ?? data;
    const result = await saveCommitment(attempt).catch(() => ({ status: "failed" } as const));
    if (result.status === "saved") {
      report?.(result.receipt);
      return { status: result.status, requestId: result.requestId };
    }
    // An interrupted response may already have committed. Retry exactly the original submission.
    return { status: result.status, requestId: previous.requestId, retry: result.status === "failed" ? attempt : undefined };
  }, { status: "idle", requestId });
  const [choice, setChoice] = useState("");
  const [terms, setTerms] = useState("");
  const reload = state.status === "conflict" || state.status === "unavailable";
  const command = kind !== "REPLY" ? kind : choice === "other" ? "COUNTER" :
    choice === "ACCEPT" || choice === "DECLINE" ? choice : null;
  const locked = pending || reload || (kind !== "OFFER" && state.status === "saved");
  const fieldsDisabled = locked || state.status === "failed";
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
        report?.(null);
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="memberId" value={memberId} />
      <input type="hidden" name="requestId" value={state.requestId} />
      <input type="hidden" name="kind" value={command ?? ""} />
      {threadId && <input type="hidden" name="threadId" value={threadId} />}
      {version !== undefined && <input type="hidden" name="expectedVersion" value={version} />}
      {children && <fieldset className="stack min-w-0 m-0 border-0 p-0" disabled={fieldsDisabled}>{children}</fieldset>}
      {kind === "REPLY" && <>
        <ReplyChoices label={t("yourReply")} name="reply"
          options={[
            { value: "ACCEPT", label: t("accept") },
            { value: "DECLINE", label: t("decline") },
          ]}
          otherLabel={t("other")} placeholder={t("newTerms")} otherName="terms"
          value={choice} text={terms} onSelect={setChoice} onText={setTerms}
          disabled={fieldsDisabled} />
        <div role="status" className="nr-item-meta">
          {command === "ACCEPT" ? t("publish", { owner }) : command === "COUNTER" ? t("counterHint") :
            command === "DECLINE" ? t("declineHint") : null}
        </div>
      </>}
      {state.status !== "idle" && state.status !== "saved" && (
        <div role="alert" className="form-message form-message-error">
          {t(state.status)}{" "}
          {(reload || state.status === "failed") && <a href={threadId ? offerHref(threadId) : "?page=1"}>
            {threadId ? t("reloadOffer") : t("reload")}
          </a>}
        </div>
      )}
      <div>
        <button type="submit" className={command === "WITHDRAW" || command === "DECLINE" ? "secondary" : undefined}
          disabled={disabled}>
          {pending ? t("saving") : state.retry ? t("retry") : command ? t(`submit.${command}`) : t("sendReply")}
        </button>
      </div>
    </form>
  );
}
