import type { SiteLocale } from "../../../i18n/routing";
import styles from "./trial.module.css";

const copy = {
  en: {
    label: "Interactive demo · No sign-in",
    heading: "Is the client ready to launch?",
    intro: "Help a consulting team roll out Northstar’s new CRM. Make six decisions about the migration, support shifts and budget.",
    start: "Start the walkthrough",
    choose: "Choose a case or download",
    download: "Download for offline use",
    note: "Your choices stay in this tab. Reload to start over.",
    cases: {
      "repair-plan": "Check whether the CRM migration is ready",
      "friday-review": "Agree on a time for Friday’s review",
      "repair-desk": "Cover the launch support shift",
      "team-calendar": "Check a software quote against a €300 budget",
      "collection-hours": "Negotiate longer support hours",
      "tool-library": "Resolve a blocked CRM rollout",
    },
  },
  es: {
    label: "Demo interactiva · En inglés",
    heading: "¿Está todo listo para el lanzamiento?",
    intro: "Ayuda a una consultora a implantar el nuevo CRM de Northstar. Toma seis decisiones sobre la migración, los turnos y el presupuesto.",
    start: "Iniciar el recorrido",
    choose: "Elegir un caso o descargar",
    download: "Descargar para usar sin conexión",
    note: "Tus decisiones se quedan en esta pestaña. Vuelve a cargarla para empezar de nuevo.",
    cases: {
      "repair-plan": "Comprobar si la migración del CRM está lista",
      "friday-review": "Acordar la hora de la revisión del viernes",
      "repair-desk": "Cubrir un turno de soporte durante el lanzamiento",
      "team-calendar": "Revisar una oferta de software con un límite de 300 €",
      "collection-hours": "Acordar la ampliación del horario de soporte",
      "tool-library": "Resolver el bloqueo del lanzamiento del CRM",
    },
  },
};

export function TrialIntro({ locale }: { locale: SiteLocale }) {
  const t = copy[locale];
  return (
    <section className={`section ${styles.trial}`} aria-labelledby="trial-title">
      <div className="container">
        <span className={`section-label ${styles.label}`}>{t.label}</span>
        <h1 id="trial-title">{t.heading}</h1>
        <p className={styles.intro}>{t.intro}</p>
        <a className="btn btn-primary" href="/try" hrefLang="en" rel="noreferrer">{t.start}</a>
        <details className={styles.options}>
          <summary>{t.choose}</summary>
          <ul>
            {Object.entries(t.cases).map(([slug, label]) => (
              <li key={slug}>
                <a href={`/try#${slug}`} hrefLang="en" rel="noreferrer">{label}</a>
              </li>
            ))}
          </ul>
          <a href="/try?download=1" download="Try-Corgtex.html" rel="noreferrer" hrefLang="en">
            {t.download}
          </a>
          <p>{t.note}</p>
        </details>
      </div>
    </section>
  );
}
