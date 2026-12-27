"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "next-intl";
import { publishOwnWork, type OwnWorkInput, type OwnWorkResult } from "@/lib/own-work";
import styles from "./own-work.module.css";

const copy = {
  en: {
    audience: "You’ll own this action. Members who can view shared work will see the title and can open the notes.",
    title: "What will you do?",
    example: "Confirm support coverage for the client launch",
    followUp: "Confirm the next handoff",
    followUpNote: "What needs checking, and who needs the result?",
    linked: "The World link appears only for people with access. Keep restricted details out of shared notes.",
    reviewHint: "Only you can follow the link back to this review while you have access. Leave private details out of the title and notes.",
    checkReview: "Check this review and its tasks before trying again.",
    reopenReview: "Reopen review",
    decision: "The task links to this decision. Check the current terms before acting.",
    review: "Reopen decision",
    changed: "We couldn’t confirm the task. Check the decision and any linked work before trying again.",
    note: "What should someone else know?",
    noteExample: "Check the rota by Friday and share the escalation contact with the client.",
    due: "Due date (optional, UTC)",
    publish: "Publish and assign to me",
    saving: "Publishing…",
    invalid: "Enter a title and a handoff note. Check the date if you added one.",
    unavailable: "You can’t publish this action now. Reopen Today to check your membership and access.",
    conflict: "This request conflicts with existing work. Check your actions before creating another.",
    failed: "We couldn’t confirm publication. Retry the same request to check it without creating a second action.",
    retry: "Retry publication",
    today: "Open Today",
  },
  es: {
    audience: "Tú serás responsable de esta acción. Quienes tengan acceso al trabajo compartido verán el título y podrán leer las notas.",
    title: "¿Qué vas a hacer?",
    example: "Confirmar los turnos de soporte para el lanzamiento",
    followUp: "Confirmar el próximo traspaso",
    followUpNote: "¿Qué hay que revisar y quién necesita el resultado?",
    linked: "Solo verán el enlace a Mundo quienes tengan acceso. Evita incluir información restringida en las notas compartidas.",
    reviewHint: "Solo tú puedes volver a esta revisión desde la tarea mientras tengas acceso. No incluyas información privada en el título ni en las notas.",
    checkReview: "Comprueba esta revisión y sus tareas antes de volver a intentarlo.",
    reopenReview: "Volver a la revisión",
    decision: "La tarea enlaza a esta decisión. Consulta las condiciones vigentes antes de actuar.",
    review: "Volver a la decisión",
    changed: "No pudimos confirmar la tarea. Revisa la decisión y el trabajo vinculado antes de volver a intentarlo.",
    note: "¿Qué debe saber el resto del equipo?",
    noteExample: "Revisar los turnos antes del viernes e indicar al cliente a quién contactar en caso de incidencia.",
    due: "Fecha límite (opcional, UTC)",
    publish: "Publicar y asignarme la acción",
    saving: "Publicando…",
    invalid: "Escribe un título y una nota para el equipo. Si añadiste una fecha, revísala.",
    unavailable: "No puedes publicar esta acción ahora. Vuelve a Hoy para comprobar tu acceso al equipo.",
    conflict: "Esta solicitud entra en conflicto con el trabajo existente. Revisa tus acciones antes de crear otra.",
    failed: "No pudimos confirmar la publicación. Reintenta la misma solicitud para comprobarla sin crear otra acción.",
    retry: "Reintentar publicación",
    today: "Abrir Hoy",
  },
};

export function OwnWork({ workspaceId, base, memberId, batchId, practice, reviewStepId }: {
  workspaceId: string; base: string; memberId: string; batchId?: string; practice?: OwnWorkInput["practice"];
  reviewStepId?: string;
}) {
  const t = copy[useLocale() === "es" ? "es" : "en"];
  const followUp = batchId || practice || reviewStepId;
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Exclude<OwnWorkResult["status"], "saved">>();
  const sending = useRef(false);
  const uncertain = useRef<OwnWorkInput | null>(null);
  const stopped = error === "conflict" || error === "unavailable";

  useEffect(() => { setReady(true); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || sending.current || stopped) return;
    sending.current = true;
    setPending(true);
    setError(undefined);
    try {
      // A dropped response can follow a successful commit. Keep its exact fields and key.
      if (!uncertain.current) {
        const fields = new FormData(event.currentTarget);
        uncertain.current = {
          workspaceId, memberId, requestId: crypto.randomUUID(), ...(batchId && { batchId }),
          ...(practice && { practice }), ...(reviewStepId && { reviewStepId }),
          title: String(fields.get("title")), bodyMd: String(fields.get("bodyMd")), dueAt: String(fields.get("dueAt")),
        };
      }
      const result = await publishOwnWork(uncertain.current);
      if (result.status === "saved") {
        window.location.assign(base + "/actions/" + encodeURIComponent(result.actionId));
        return;
      }
      if (result.status !== "failed") uncertain.current = null;
      setError(result.status);
    } catch {
      setError("failed");
    }
    sending.current = false;
    setPending(false);
  }

  return (
    <form method="post" onSubmit={submit} className={styles.form} data-own-work data-ready={ready} aria-busy={pending}>
      {reviewStepId && <p>{t.reviewHint}</p>}
      <fieldset disabled={!ready || pending || stopped || error === "failed"}>
        <label>{t.title}
          <input name="title" required maxLength={160} placeholder={followUp ? t.followUp : t.example} />
        </label>
        <label>{t.note}
          <textarea name="bodyMd" rows={3} required maxLength={2000} placeholder={followUp ? t.followUpNote : t.noteExample} />
        </label>
        <label>{t.due}
          <input name="dueAt" type="date" max="9999-12-31" />
        </label>
      </fieldset>
      <p>{t.audience}{batchId && ` ${t.linked}`}{practice && ` ${t.decision}`}</p>
      {error && <div className="form-message form-message-error" role="alert">
        {stopped && reviewStepId ? <>{t.checkReview} <a className="nr-link"
          href={base + "/today?focus=1&question=" + encodeURIComponent(reviewStepId)}>{t.reopenReview}</a></>
          : stopped && practice ? <>{t.changed} <a className="nr-link"
          href={base + "/practices?case=" + encodeURIComponent(practice.caseId)}>{t.review}</a></>
          : <>{t[error]} {stopped && <a className="nr-link" href={base + "/today"}>{t.today}</a>}</>}
      </div>}
      <button type="submit" disabled={!ready || pending || stopped}>
        {pending ? t.saving : error === "failed" ? t.retry : t.publish}
      </button>
    </form>
  );
}
