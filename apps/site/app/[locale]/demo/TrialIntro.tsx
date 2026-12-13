import type { SiteLocale } from "../../../i18n/routing";
import styles from "./trial.module.css";

const copy = {
  en: {
    label: "Interactive demo · In English",
    heading: "How would your team decide?",
    intro: "Step into a fictional studio. Switch roles and see what changes when you make a commitment, pass on a shift or raise an objection.",
    start: "Try without signing in",
    download: "Download for offline use",
    note: "Your choices stay in this tab. Reload to start over.",
    choose: "Choose a situation",
    cases: {
      "friday-review": "Agree on new hours for Friday",
      "repair-desk": "Find cover for the repair desk",
      "team-calendar": "Decide what to buy with €300",
      "collection-hours": "Revisit a trial after an objection",
      "tool-library": "See what a block means for a vote",
    },
  },
  es: {
    label: "Demo interactiva · En inglés",
    heading: "¿Cómo decidiría tu equipo?",
    intro: "Entra en un estudio ficticio. Cambia de rol y descubre qué pasa al aceptar un compromiso, rechazar un turno o plantear una objeción.",
    start: "Probar sin iniciar sesión",
    download: "Descargar para usar sin conexión",
    note: "Tus decisiones se quedan en esta pestaña. Vuelve a cargarla para empezar de nuevo.",
    choose: "Elige una situación",
    cases: {
      "friday-review": "Acordar otro horario para el viernes",
      "repair-desk": "Cubrir un turno en el taller",
      "team-calendar": "Decidir qué comprar con 300 €",
      "collection-hours": "Revisar una prueba tras una objeción",
      "tool-library": "Ver qué implica un bloqueo en una votación",
    },
  },
};

export function TrialIntro({ locale }: { locale: SiteLocale }) {
  const t = copy[locale];
  return (
    <section className={styles.trial} aria-labelledby="trial-title">
      <div className={`container ${styles.grid}`}>
        <div>
          <p className={styles.label}>{t.label}</p>
          <h1 id="trial-title">{t.heading}</h1>
          <p className={styles.intro}>{t.intro}</p>
          <div className={styles.links}>
            <a className="btn btn-primary" href="/try" hrefLang="en" rel="noreferrer">
              {t.start} <span aria-hidden="true">→</span>
            </a>
            <a className={styles.download} href="/try?download=1" download="Try-Corgtex.html" rel="noreferrer" hrefLang="en">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M9 1v11m-4-4 4 4 4-4M2 12v4h14v-4" />
              </svg>
              {t.download}
            </a>
          </div>
          <p className={styles.note}>{t.note}</p>
        </div>
        <nav className={styles.cases} aria-labelledby="trial-cases">
          <h2 id="trial-cases" className={styles.label}>{t.choose}</h2>
          <ol>
            {Object.entries(t.cases).map(([slug, label], index) => (
              <li key={slug}>
                <a href={`/try#${slug}`} hrefLang="en" rel="noreferrer">
                  <span className={styles.number} aria-hidden="true">0{index + 1}</span>
                  {label}
                  <span aria-hidden="true">→</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </div>
    </section>
  );
}
