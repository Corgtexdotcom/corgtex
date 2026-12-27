import { ArrowLeft, ArrowRight, CalendarClock, Coins, HandHeart, Search, Users, Vote, Waypoints } from "lucide-react";
import { useTranslations } from "next-intl";
import { OwnWork } from "@/components/OwnWork";
import styles from "./start-work.module.css";

type Props = {
  workspaceId: string;
  base: string;
  memberId: string;
  admin: boolean;
  hasPeer: boolean;
  practices: boolean;
  commitments: boolean;
};

const paths = {
  find: Search, offer: HandHeart, SHIFT: CalendarClock, ADVICE: Coins, CONSENT: Waypoints, BALLOT: Vote,
  team: Users, members: Users,
};

export function StartWork({ workspaceId, base, memberId, admin, hasPeer, practices, commitments }: Props) {
  const t = useTranslations("startWork");
  function path(name: keyof typeof paths, href: string) {
    const Icon = paths[name];
    return (
      <a className={styles.path} data-start-path={name} href={base + href}>
        <Icon size={19} aria-hidden="true" />
        <span><strong>{t(`${name}.title`)}</strong><span>{t(`${name}.hint`)}</span></span>
        <ArrowRight size={16} aria-hidden="true" />
      </a>
    );
  }

  return (
    <div className={styles.root} data-work-start>
      <a className={styles.back} href={base + "/today"}><ArrowLeft size={16} aria-hidden="true" />{t("today")}</a>
      <h1>{t("title")}</h1>
      <p className={styles.intro}>{t("intro")}</p>
      <a className={styles.skip} href="#start-options">{t("other")} <ArrowRight size={16} aria-hidden="true" /></a>
      <div className={styles.grid}>
        <section className={styles.form}>
          <h2>{t("own")}</h2>
          <OwnWork workspaceId={workspaceId} memberId={memberId} base={base} />
        </section>
        <nav id="start-options" aria-label={t("other")} className={styles.menu}>
          <h2>{t("other")}</h2>
          {practices && path("find", "/practices/find")}
          {commitments && hasPeer && path("offer", "/actions/commitments")}
          {practices && admin && hasPeer && (
            <>
              {path("SHIFT", "/practices?start=SHIFT")}
              {path("ADVICE", "/practices?start=ADVICE")}
              {path("CONSENT", "/practices?start=CONSENT")}
              {path("BALLOT", "/practices?start=BALLOT")}
            </>
          )}
          {(!practices || !admin || !hasPeer) && path("team", "/team")}
          {(practices || commitments) && !hasPeer && (
            admin ? path("members", "/settings?tab=members") : <p className={styles.note}>{t("alone")}</p>
          )}
          {practices && !admin && hasPeer && <p className={styles.note}>{t("authority")}</p>}
        </nav>
      </div>
    </div>
  );
}
