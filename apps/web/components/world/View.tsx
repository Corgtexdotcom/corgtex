import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowRightLeft, Bot, Box, Building2, CheckSquare, ChevronRight,
  Factory, Focus as Reset, List, Minus, Package, Plus, RotateCcw, RotateCw, Truck, Warehouse, MapPin, UserRound, Users } from "lucide-react";
import type { Viewport } from "./scene";
import { LotReference } from "./LotReference";
import { entryKey, matches, taskDate, type Entry, type Focus, type PanelProps, type Scene } from "./model";
import type { FactoryLot } from "./factory";
import s from "./world.module.css";

function Glyph({ kind }: { kind: string }) {
  const Icon = ({ agent: Bot, task: CheckSquare, circle: Building2, flow: Factory, batch: Package, stage: Box,
    delivery: Truck, supplier: Warehouse, customer: MapPin, person: UserRound, handoff: ArrowRightLeft, role: Users } as Record<string, typeof Bot>)[kind] ?? Box;
  return <Icon size={17} aria-hidden />;
}

export function Badge({ entry }: { entry: Entry }) {
  const t = useTranslations("worldWork");
  return entry.question ? <span className={s.question} aria-label={t("review")}>?</span>
    : entry.handoff ? <span className={s.handoff} aria-label={t("handoff")}><ArrowRightLeft size={13} /></span> : null;
}

export function Line({ entry, go, active }: { entry: Entry; go: PanelProps["go"]; active?: boolean }) {
  const t = useTranslations("worldWork");
  const locale = useLocale();
  const due = entry.due;
  const overdue = due && due.slice(0, 10) < new Date().toISOString().slice(0, 10);
  return <button className={s.item} data-kind={entry.kind} data-offer={entry.kind === "handoff" ? entry.id : undefined}
    aria-pressed={active} onClick={() => go(entry.kind, entry.id, entry.stage)}>
    <span className={s.symbol}><Glyph kind={entry.kind} /></span>
    <span className={s.grow}>{entry.name}{entry.detail && <small>{entry.detail}</small>}
      {entry.lotRef && <LotReference code={entry.lotRef} />}
      {due && <small className={overdue ? s.overdue : undefined}>
        {t(overdue ? "late" : "taskDue")} · <time dateTime={due}>{taskDate(due, locale)}</time>
      </small>}
    </span>
    <Badge entry={entry} /><ChevronRight size={15} aria-hidden />
  </button>;
}

export function Rows({ entries, go, focus, empty, size = 12, revealOffer }: {
  entries: Entry[]; go: PanelProps["go"]; focus?: Focus; empty?: ReactNode; size?: number; revealOffer?: string;
}) {
  const t = useTranslations("world");
  const [limit, setLimit] = useState(size);
  if (!entries.length) return empty ?? null;
  // Reveal the page containing the returning selection before restoring focus.
  const target = revealOffer ? entries.findIndex(e => e.kind === "handoff" && e.id === revealOffer) : -1;
  const visible = Math.max(limit, Math.ceil((target + 1) / size) * size);
  return <div className={s.rows}>
    {entries.slice(0, visible).map(e => <Line key={entryKey(e)} entry={e} go={go}
      active={focus && matches(focus, e)} />)}
    {entries.length > visible && <button className={s.link} onClick={() => setLimit(visible + size)}>{t("more")}</button>}
  </div>;
}

export function Pager({ page, more, change, label }: { page: number; more: boolean; change: (n: number) => void; label: string }) {
  const t = useTranslations("world");
  if (!more && page <= 1) return null;
  return <div className={s.row}>
    <button disabled={page <= 1} aria-label={t("previous", { label })} onClick={() => change(page - 1)}><ArrowLeft size={15} /></button>
    <small>{label} · {page}</small>
    <button disabled={!more} aria-label={t("next", { label })} onClick={() => change(page + 1)}><ArrowRight size={15} /></button>
  </div>;
}

export function Switch({ flat, setFlat }: { flat: boolean; setFlat: (value: boolean) => void }) {
  const t = useTranslations("world");
  return <div className={s.switch} aria-label={t("view")}>
    <button aria-label={t("space")} aria-pressed={!flat} onClick={() => setFlat(false)}><Box size={16} />3D</button>
    <button aria-label={t("list")} aria-pressed={flat} onClick={() => setFlat(true)}><List size={17} />{t("listLabel")}</button>
  </div>;
}

export function View({ scene, entries, lots, focus, go, fallback, page, pages, setPage }: {
  scene: Scene; entries: Entry[]; lots: FactoryLot[]; focus: Focus; go: PanelProps["go"]; fallback: () => void;
  page: number; pages: number; setPage: (n: number) => void;
}) {
  const t = useTranslations("world");
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const viewport = useRef<Viewport | null>(null);
  const live = useRef({ entries, go, fallback, lots, traffic: "" });
  const [ready, setReady] = useState(false);
  // Updating an ETA or tracing a trip must not rebuild the landscape or reset the camera.
  const signature = JSON.stringify(scene.type === "company" ? { ...scene, trips: [] } : scene);
  const traffic = scene.type === "company" ? JSON.stringify(scene.trips) : "";

  useEffect(() => {
    live.current = { entries, go, fallback, lots, traffic };
    viewport.current?.sync(lots, traffic);
  }, [entries, go, fallback, lots, traffic]);

  useEffect(() => {
    let stopped = false;
    const fail = () => { if (!stopped) live.current.fallback(); };
    import("./scene").then(({ mount }) => {
      if (stopped || !canvas.current || !labels.current) return;
      const api = mount(canvas.current, labels.current, JSON.parse(signature) as Scene, (i, lotId) => {
        const entry = live.current.entries[i];
        if (lotId) live.current.go("batch", lotId);
        else if (entry) live.current.go(entry.kind, entry.id, entry.stage);
      }, fail);
      viewport.current = api;
      api.sync(live.current.lots, live.current.traffic);
      setReady(true);
    }).catch(fail);
    return () => {
      stopped = true;
      viewport.current?.dispose();
      viewport.current = null;
    };
  }, [signature]);

  return <>
    <canvas ref={canvas} className={s.canvas} aria-hidden />
    {!ready && <span className={s.loading} role="status">Opening 3D view…</span>}
    <div className={s.labels} ref={labels} hidden={!ready}>
      {entries.map(e => <button key={entryKey(e)} title={e.name + " · " + e.detail}
        className={s.pin} data-kind={e.kind} aria-label={e.kind === "delivery" ? e.name + " · " + e.detail : undefined} aria-pressed={matches(e, focus)} onClick={() => go(e.kind, e.id, e.stage)}>
        <Badge entry={e} />
        {e.kind === "delivery" ? <Truck size={16} aria-hidden /> : <span className={s.truncate}>{e.name}</span>}
      </button>)}
    </div>
    <div className={s.tools}>
      {pages > 1 && <Pager label={scene.type === "room" ? t("seats") : t("places")} page={page + 1}
        more={page + 1 < pages} change={n => setPage(n - 1)} />}
      <div className={s.camera}>
        {([
          ["left", "Rotate left", RotateCcw], ["right", "Rotate right", RotateCw], ["reset", "Fit view", Reset],
          ["out", "Zoom out", Minus], ["in", "Zoom in", Plus],
        ] as const).map(([action, name, Icon]) => <button key={action} aria-label={name} title={name}
          onClick={() => viewport.current?.move(action)}><Icon size={17} /></button>)}
      </div>
    </div>
  </>;
}
