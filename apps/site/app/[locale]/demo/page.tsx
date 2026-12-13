import type { Metadata } from "next";
import { DemoGateForm } from "../../../components/DemoGateForm";
import { ScrollReveal } from "../../../components/ScrollReveal";
import { localeFromParams, type LocaleParams } from "../../../lib/locale";
import { buildMetadata } from "../../../lib/metadata";
import { getSiteConfig } from "../../../lib/site";
import { TrialIntro } from "./TrialIntro";

// Read the launch switch on the running site, including after a rollback.
export const dynamic = "force-dynamic";

const copy = {
  en: {
    metadata: {
      title: "Live Demo",
      description: "Access the Corgtex live demo instantly with a work email. No sales call required.",
    },
    trialMetadata: {
      title: "Try Corgtex",
      description: "Explore five team decisions with fictional colleagues, or open the live demo with your work email.",
    },
    label: "Live Demo",
    title: "Open the guided Corgtex demo.",
    body: "Enter your work email for instant access to the read-only Johnson & Johnson demo. You can take the guided tour first, then keep exploring.",
    note: "Instant access. No sales call required.",
    briefingPrompt: "Prefer a founder-led walkthrough?",
    briefing: "Schedule a Briefing",
  },
  es: {
    metadata: {
      title: "Demo en vivo",
      description: "Accede al demo en vivo de Corgtex al instante con tu correo de trabajo. No se requiere llamada comercial.",
    },
    trialMetadata: {
      title: "Prueba Corgtex",
      description: "Explora cinco decisiones con un equipo ficticio en inglés o abre la demo en vivo con tu correo de trabajo.",
    },
    label: "Demo en vivo",
    title: "Abre la demo guiada de Corgtex.",
    body: "Ingresa tu correo de trabajo para acceder al instante a la demo de solo lectura de Johnson & Johnson. Puedes hacer primero el recorrido guiado y luego explorar libremente.",
    note: "Acceso instantáneo. No se requiere llamada comercial.",
    briefingPrompt: "¿Prefieres una explicación guiada por el fundador?",
    briefing: "Agendar una sesión",
  },
} as const;

export async function generateMetadata({ params }: LocaleParams): Promise<Metadata> {
  const locale = await localeFromParams(params);
  const metadata = process.env.CORGTEX_TRY === "1" ? copy[locale].trialMetadata : copy[locale].metadata;
  return buildMetadata({ ...metadata, locale, path: "/demo" });
}

export default async function DemoPage({ params }: LocaleParams) {
  const locale = await localeFromParams(params);
  const t = copy[locale];
  const { bookDemoUrl } = getSiteConfig();
  const offerTrial = process.env.CORGTEX_TRY === "1";
  const Heading = offerTrial ? "h2" : "h1";

  return (
    <>
      {offerTrial && <TrialIntro locale={locale} />}
      <section className={`section demo-access-section${offerTrial ? " section-ruled" : ""}`}>
        <div className="container demo-access-shell">
          <ScrollReveal>
            <span className="section-label">{t.label}</span>
            <Heading>{t.title}</Heading>
            <p>{t.body}</p>
          </ScrollReveal>
          <ScrollReveal delay={100}>
            <div className="demo-access-form">
              <DemoGateForm />
              <p className="demo-access-note">{t.note}</p>
            </div>
          </ScrollReveal>
          <ScrollReveal delay={200}>
            <div className="demo-access-secondary">
              <span>{t.briefingPrompt}</span>
              <a href={bookDemoUrl} target="_blank" rel="noopener noreferrer">
                {t.briefing}
              </a>
            </div>
          </ScrollReveal>
        </div>
      </section>
    </>
  );
}
