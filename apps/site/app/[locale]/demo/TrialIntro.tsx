import type { SiteLocale } from "../../../i18n/routing";
import styles from "./trial.module.css";

const copy = {
  en: {
    label: "Interactive demo · No sign-in",
    heading: "What would you do next?",
    intro: "Help a fictional team choose a room. Ask for details, update the plan or come back to it later.",
    start: "Start the walkthrough",
    choose: "Choose a case or download",
    download: "Download for offline use",
    note: "Your choices stay in this tab. Reload to start over.",
    cases: {
      "repair-plan": "Choose a room for Saturday’s repairs",
      "friday-review": "Agree on a time for Friday’s review",
      "repair-desk": "Find cover for the repair desk",
      "team-calendar": "Check a quote against a €300 budget",
      "collection-hours": "Revise pickup hours after an objection",
      "tool-library": "Resolve a blocked vote",
    },
  },
  es: {
    label: "Demo interactiva · En inglés",
    heading: "¿Qué harías ahora?",
    intro: "Elige una sala con un equipo ficticio sin iniciar sesión. Pide más detalles, actualiza el plan o vuelve más tarde.",
    start: "Iniciar el recorrido",
    choose: "Elegir un caso o descargar",
    download: "Descargar para usar sin conexión",
    note: "Tus decisiones se quedan en esta pestaña. Vuelve a cargarla para empezar de nuevo.",
    cases: {
      "repair-plan": "Elegir una sala para el taller del sábado",
      "friday-review": "Acordar la hora de la revisión del viernes",
      "repair-desk": "Cubrir un turno en el taller",
      "team-calendar": "Comprobar si una oferta cumple el límite de 300 €",
      "collection-hours": "Ajustar la hora de recogida tras una objeción",
      "tool-library": "Resolver una votación bloqueada",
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
