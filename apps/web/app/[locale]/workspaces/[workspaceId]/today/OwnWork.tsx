"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "next-intl";
import { publishOwnWork, type OwnWorkInput, type OwnWorkResult } from "./own-work";
import styles from "./own-work.module.css";

const copy = {
  en: {
    audience: "You’ll own this action. Members who can view shared work will see the title and can open the notes.",
    title: "What will you do?",
    example: "Confirm Saturday’s repair desk hours",
    note: "What should someone else know?",
    noteExample: "Check the rota by Friday. If nobody can cover the desk, update the opening hours.",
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
    example: "Confirmar el horario del taller de reparaciones del sábado",
    note: "¿Qué debe saber el resto del equipo?",
    noteExample: "Revisar los turnos antes del viernes. Si nadie puede cubrir el turno, actualizar el horario de apertura.",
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

export function OwnWork({ workspaceId, base, memberId }: { workspaceId: string; base: string; memberId: string }) {
  const t = copy[useLocale() === "es" ? "es" : "en"];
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
          workspaceId, memberId, requestId: crypto.randomUUID(),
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
      <fieldset disabled={!ready || pending || stopped || error === "failed"}>
        <label>{t.title}
          <input name="title" required maxLength={160} placeholder={t.example} />
        </label>
        <label>{t.note}
          <textarea name="bodyMd" rows={3} required maxLength={2000} placeholder={t.noteExample} />
        </label>
        <label>{t.due}
          <input name="dueAt" type="date" max="9999-12-31" />
        </label>
      </fieldset>
      <p>{t.audience}</p>
      {error && <div className="form-message form-message-error" role="alert">
        {t[error]} {stopped && <a className="nr-link" href={base + "/today"}>{t.today}</a>}
      </div>}
      <button type="submit" disabled={!ready || pending || stopped}>
        {pending ? t.saving : error === "failed" ? t.retry : t.publish}
      </button>
    </form>
  );
}
