"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { LotReference } from "./LotReference";
import { lotReference } from "./lot-reference";
import { holdOptions, holdQuestion } from "./hold";
import { OwnWork } from "@/components/OwnWork";
import { ShipmentShortage } from "./ShipmentShortage";
import { BatchWorkLinks } from "./BatchWorkLinks";
import { ClientReplyNotice } from "./ClientReplyNotice";
import { ReplyFollowUp } from "./ReplyFollowUp";
import { ServiceResultNotes } from "./ServiceResultNotes";
import {
  ArrowDown, ArrowRight, ArrowUp, ChevronRight, CirclePause, MapPinned, MessageCircle, Plus, Trash2,
} from "lucide-react";
import { deliveryHolds, loadDetails, visibleBatches } from "./company";
import { stageResponsibility, type Focus, type PanelProps } from "./model";
import { BatchFocusLink, DeliveryFields, formatUnits as count, inTransit, readArrival, readDispatch, Shipment, TrackingOption } from "./Shipping";
import { Rows } from "./View";
import s from "./world.module.css";

type Data = PanelProps["data"];
type Flow = Data["flows"][number];
type Stage = Flow["stages"][number];
type Batch = Data["batches"][number];
type RouteProps = PanelProps & { flow: Flow };
type BatchProps = RouteProps & { batch: Batch };
const dateOptions: Intl.DateTimeFormatOptions = {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
};
const when = new Intl.DateTimeFormat("en", dateOptions);
function useBatchStatus() {
  const t = useTranslations("world");
  return (flow: Flow, batch: Pick<Batch, "status" | "delivery" | "proofRecordedAt">, showRoute = false) => {
    const { status, delivery } = batch;
    if (showRoute && delivery?.direction === "outbound") {
      const route = t(delivery.arrivedAt ? "arrived" : "onWay", { destination: delivery.destination });
      return delivery.carrier ? route + " · " + delivery.carrier : route;
    }
    if (batch.proofRecordedAt) return t("documented");
    if (status === "shipped" && flow.finish === "complete") return t("done");
    if (delivery && !delivery.arrivedAt) return t("direction", { direction: t(delivery.direction) });
    if (delivery?.direction === "outbound" && delivery.arrivedAt) return t("delivered");
    return t(({ incoming: "inbound", active: "inProgress", held: "paused", shipped: "untracked", rejected: "rejected" } as const)[status]);
  };
}
const stations = {
  receiving: "Receiving dock", assembly: "Workstation", quality: "Inspection", packing: "Packing", dispatch: "Dispatch dock",
};

type Step = {
  key: number; name: string; kind: string; circleId: string; roleId: string; minYield: string;
};
function step(key: number, name = "", kind = "", minYield = ""): Step {
  return { key, name, kind, minYield, circleId: "", roleId: "" };
}
const presets = {
  production: {
    title: "Production line", unit: "units", output: "Finished goods",
    stages: [step(0, "Receiving", "receiving"), step(1, "Assembly", "assembly"), step(2, "Quality", "quality", "95"),
      step(3, "Packing", "packing"), step(4, "Dispatch", "dispatch")],
  },
  service: {
    title: "Client delivery", unit: "requests", output: "Completed requests",
    stages: [step(0, "Intake"), step(1, "Delivery team"), step(2, "Peer review"), step(3, "Client handoff")],
  },
  custom: { title: "", unit: "", output: "", stages: [step(0)] },
};

function owner(data: Data, stage: Pick<Stage, "roleId" | "circleId">) {
  const circle = data.circles.find(c => c.id === stage.circleId);
  const role = data.roles.find(r => r.id === stage.roleId && r.circleId === circle?.id);
  return role?.name ?? circle?.name ?? (stage.circleId ? "Owner unavailable" : "Workspace admins");
}

function validateText(event: FormEvent<HTMLFormElement>, required = "Enter a value.") {
  const field = event.target;
  if ((field instanceof HTMLInputElement && field.type === "text" || field instanceof HTMLTextAreaElement) && field.required) {
    field.setCustomValidity(field.value.trim() ? "" : required);
  }
}

function CreateFlow({ data, busy, send, go }: PanelProps) {
  const [template, setTemplate] = useState<keyof typeof presets>("production");
  const [steps, setSteps] = useState(presets.production.stages);
  const nextKey = useRef(8);
  function edit(index: number, change: Partial<Step>) {
    setSteps(steps.map((item, i) => i === index ? { ...item, ...change } : item));
  }
  function move(index: number, to: number) {
    const updated = [...steps];
    updated.splice(to, 0, ...updated.splice(index, 1));
    setSteps(updated);
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const stages = steps.map(({ name, kind, circleId, roleId, minYield }) => ({
      name, ...(kind && { kind }), ...(circleId && { circleId }), ...(roleId && { roleId }),
      ...(minYield !== "" && { minYield: Number(minYield) }),
    }));
    const result = await send({
      kind: "createFlow", title: form.get("title"), output: form.get("output"), unit: form.get("unit"), stages,
      finish: template === "production" ? "ship" : "complete",
    }, "Flow created");
    if (result?.flowId) go("flow", result.flowId);
  }
  const preset = presets[template];
  return <>
    <h2>New flow</h2>
    <form onSubmit={create} onInput={validateText}>
      <label>Starting point
        <select value={template} onChange={event => {
          const key = event.target.value as keyof typeof presets;
          setTemplate(key);
          setSteps(presets[key].stages);
        }}>
          <option value="production">Production line</option>
          <option value="service">Client delivery</option>
          <option value="custom">Start from scratch</option>
        </select>
      </label>
      <div className={s.stack} key={template}>
        <label>Flow name<input name="title" required maxLength={100} defaultValue={preset.title} placeholder="Order fulfillment" /></label>
        <label>Output<input name="output" required maxLength={120} defaultValue={preset.output} placeholder="Packed orders" /></label>
        <label>Unit counted at every stage<input name="unit" required maxLength={40} defaultValue={preset.unit} placeholder="orders" /></label>
      </div>
      <h3>Stages</h3>
      <small className={s.muted}>Open a stage to assign a circle or role. Unassigned stages are run by workspace admins.</small>
      {steps.map((item, i) => <details className={s.block} key={`${template}-${item.key}`} open={item.key >= 8 || template === "custom"}>
        <summary>{i + 1}. {item.name || "New stage"}
          <br /><small className={s.muted}>{owner(data, item)}{item.minYield ? ` · ${item.minYield}% minimum` : ""}</small>
        </summary>
        <div className={s.stack}>
          <label>Stage name<input required maxLength={80} value={item.name} onChange={e => edit(i, { name: e.target.value })} /></label>
          <label>Responsible circle
            <select value={item.circleId} onChange={e => edit(i, { circleId: e.target.value, roleId: "" })}>
              <option value="">Workspace admins</option>
              {data.circles.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {item.circleId && <label>Who can act
            <select value={item.roleId} onChange={e => edit(i, { roleId: e.target.value })}>
              <option value="">Any role in this circle</option>
              {data.roles.filter(r => r.circleId === item.circleId).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>}
          {template === "production" && <label>Station
            <select value={item.kind} onChange={e => edit(i, { kind: e.target.value })}>
              <option value="">Automatic</option>
              {Object.entries(stations).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>}
          <label>Minimum yield (%)
            <input type="number" min="0" max="100" step="0.01" placeholder="No check" value={item.minYield}
              onChange={e => edit(i, { minYield: e.target.value })} />
          </label>
          <small className={s.muted}>Lower outputs pause here for a decision.</small>
          <div className={s.row}>
            <button type="button" aria-label="Move earlier" title="Move earlier" disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={16} /></button>
            <button type="button" aria-label="Move later" title="Move later" disabled={i === steps.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={16} /></button>
            <button type="button" disabled={steps.length === 1} onClick={() => setSteps(steps.filter(row => row !== item))}>
              <Trash2 size={15} /> Remove
            </button>
          </div>
        </div>
      </details>)}
      {steps.length < 8 && <button type="button" className={s.link} onClick={() => setSteps([...steps, step(nextKey.current++)])}>
        <Plus size={16} /> Add stage
      </button>}
      <button className={s.primary} disabled={busy}>Create flow</button>
    </form>
  </>;
}

function Receive({ flow, busy, send, go }: RouteProps) {
  const t = useTranslations("world");
  const [incoming, setIncoming] = useState(false);
  const service = flow.finish === "complete";
  async function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const timing = incoming ? readArrival(event.currentTarget, t) : {};
    if (!timing) return;
    const result = await send({
      kind: incoming ? "expect" : "receive", flowId: flow.id, label: form.get("label"),
      supplier: form.get("supplier"), units: Number(form.get("units")), ...timing,
    }, service ? "Request added" : incoming ? "Incoming delivery added" : "Batch received");
    if (result?.batchId) go(incoming ? "delivery" : "batch", result.batchId);
  }
  return <>
    <small className={s.eyebrow}>{flow.title}</small>
    <h2>{service ? "Add a request" : incoming ? "Incoming delivery" : "Receive a batch"}</h2>
    {flow.finish !== "complete" && <div className={s.row}>
      <div className={s.switch} role="group" aria-label="Delivery status">
        <button type="button" aria-pressed={!incoming} onClick={() => setIncoming(false)}>Receive now</button>
        <button type="button" aria-pressed={incoming} onClick={() => setIncoming(true)}>{t("transit")}</button>
      </div>
    </div>}
    <form onSubmit={receive} onInput={validateText}>
      <label>{service ? "Request name" : "Batch name"}<input name="label" required maxLength={100}
        placeholder={service ? "Brief or reference" : "Order or delivery reference"} /></label>
      <label>{service ? "Client or requester" : "Supplier or source"}<input name="supplier" required maxLength={120} placeholder="Company or team" /></label>
      <label>Quantity in {flow.unit}<input name="units" type="number" inputMode="numeric" required min="1" max="1000000000" /></label>
      {incoming && <>
        <DeliveryFields />
        <small>Quantity enters {flow.stages[0].name} when someone confirms receipt.</small>
      </>}
      <button className={s.primary} disabled={busy}>{service ? "Start at " + flow.stages[0].name
        : incoming ? "Add delivery" : "Receive at " + flow.stages[0].name}</button>
    </form>
  </>;
}

function Responsibility({ stage, data, go, contactHolder, clientRequest }: Pick<PanelProps, "data" | "go" | "contactHolder"> & {
  stage: Stage; clientRequest?: Focus["clientRequest"];
}) {
  const t = useTranslations("world");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(5);
  const circle = data.circles.find(c => c.id === stage.circleId);
  const { role, members } = stageResponsibility(data.roles, stage);
  const people = data.people.filter(p => members.has(p.id) && p.id !== data.viewer.id && p.name.toLowerCase().includes(search.toLowerCase()));
  return <div className={s.stack}>
    <h3>{t("owner")}</h3>
    {circle ? <button type="button" className={s.link} onClick={() => role ? go("role", role.id, undefined, clientRequest) : go("circle", circle.id)}>
      {circle.name}{role ? ` · ${role.name}` : ""} <ChevronRight size={15} />
    </button> : <p>{t(stage.circleId ? "ownerMissing" : "admins")}</p>}
    {!stage.roleId && people.length > 0 && <small className={s.muted}>{t("shared")}</small>}
    {members.size > 5 && <input type="search" value={search} onChange={e => setSearch(e.target.value)}
      placeholder={t("find")} aria-label={t("findOwner")} />}
    {people.slice(0, limit).map(person => <button key={person.id} className={s.item}
      onClick={() => role ? contactHolder(role, person.id, clientRequest) : go("person", person.id)}>
      <MessageCircle size={15} /> {person.name}
    </button>)}
    {people.length > limit && <button className={s.link} onClick={() => setLimit(limit + 5)}>{t("more")}</button>}
    {circle && !members.size && <small className={s.muted}>
      {t("unassigned")}
    </small>}
  </div>;
}

function Advance({ batch, flow, busy, send }: BatchProps) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const [units, setUnits] = useState(String(batch.units));
  const [note, setNote] = useState("");
  const service = flow.finish === "complete";
  const [asking, setAsking] = useState(false);
  const amount = Number(units);
  const next = flow.stages[batch.stage + 1];
  const minimum = flow.stages[batch.stage].minYield ?? 0;
  const valid = Number.isInteger(amount) && amount > 0 && amount <= batch.units;
  const pause = valid && amount * 10_000 < batch.units * Math.round(minimum * 100);
  const move = next ? t("move", { stage: next.name }) : service && batch.units === 1 ? t("completeRequest")
    : `${t(service ? "complete" : "ship")} ${valid ? count(amount) : ""} ${flow.unit}`;
  const ref = { batchId: batch.id, version: batch.version };
  if (asking) return <form onInput={e => validateText(e, t("required"))} onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send({ ...ref, kind: "hold", question: form.get("question") }, service ? t("holdService") : t("holdLot"));
  }}>
    <label>{t("question")}<textarea required name="question" maxLength={400} rows={3} /></label>
    <div className={s.row}>
      <button className={s.primary} disabled={busy}>{t("putOnHold")}</button>
      <button type="button" className={s.link} onClick={() => setAsking(false)}>{t("cancel")}</button>
    </div>
  </form>;
  return <form onInput={e => validateText(e, t("required"))} onSubmit={event => {
    event.preventDefault();
    const dispatch = readDispatch(event.currentTarget, t);
    if (!dispatch) return;
    const success = service ? (next ? t("movedService") : t("completedService")) : next ? t("movedLot") : t("sentLot");
    void send({ ...ref, kind: "advance", units: amount, ...dispatch, ...(note.trim() && { note: note.trim() }) },
      pause ? t("forReview") : success);
  }}>
    {(!service || batch.units > 1) && <label>{t("output", { unit: flow.unit })}
      <input type="number" inputMode="numeric" required min="1" max={batch.units} value={units} onChange={e => setUnits(e.target.value)} />
    </label>}
    {service && next && (!pause || note) && <label>{t("note", { stage: next.name })}
      <textarea name="note" maxLength={400} rows={2} value={note} onChange={e => setNote(e.target.value)}
        placeholder={batch.serviceUpdate?.kind === "returned" ? t("changed") : t("handoff")} />
      <small>{t("visibility")}</small>
    </label>}
    {pause ? <small className={s.warning}>{t(service ? "pauseRequest" : "pauseLot", { minimum: count(minimum) })}</small>
      : valid && amount < batch.units && <small className={s.warning}>{t("willLose", { amount: count(batch.units - amount), unit: flow.unit })}</small>}
    {minimum > 0 && !pause && <small className={s.muted}>{t("minimum", { minimum: count(minimum) })}</small>}
    {!next && flow.finish !== "complete" && <TrackingOption batchId={batch.id} paused={pause} />}
    <button className={s.primary} disabled={busy || !valid || (pause && !!note.trim())}>{pause ? t("report") : move} <ArrowRight size={16} /></button>
    {note.trim() ? <small>{t("clearNote")}</small> :
      <button type="button" className={s.link} onClick={() => setAsking(true)}><CirclePause size={15} /> {t("ask")}</button>}
  </form>;
}

function Resolve({ batch, flow, busy, send }: BatchProps) {
  const t = useTranslations("world");
  const [decision, choose] = useState<"release" | "rework" | "reject">();
  const service = flow.finish === "complete";
  const next = flow.stages[batch.stage + 1];
  const locale = useLocale();
  const options = holdOptions(locale, {
    units: batch.units, proposedUnits: batch.proposedUnits, unit: flow.unit, service,
    previous: flow.stages[batch.stage - 1]?.name, current: flow.stages[batch.stage].name, next: next?.name,
  });
  const reason = t(service && decision === "rework" ? "requestChanges" : "reason");
  const reject = t(service ? "rejectRequest" : "rejectBatch");
  const selected = options.find(option => option[0] === decision);
  return <form className={s.decision} onInput={e => validateText(e, t("required"))} onSubmit={event => {
    event.preventDefault();
    if (!decision) return;
    const note = new FormData(event.currentTarget).get("note");
    const dispatch = readDispatch(event.currentTarget, t);
    if (!dispatch) return;
    void send({ kind: "resolve", batchId: batch.id, version: batch.version, decision, note, ...dispatch }, t("recorded"));
  }}>
    <div className={s.row} role="group" aria-label={t("resolve")}>
      {options.map(([key, label]) => <button type="button" key={key} aria-pressed={key === decision}
        className={key === decision ? s.primary : undefined} onClick={() => choose(key)}>{label}</button>)}
    </div>
    <div role="status">{selected && <p>{selected[2]}</p>}</div>
    {selected && <>
      <label>{reason}
        <textarea name="note" rows={2} required maxLength={400} />
        {service && <small>{t("visibility")}</small>}
      </label>
      {decision === "release" && batch.proposedUnits !== null && !next && flow.finish !== "complete" && <TrackingOption batchId={batch.id} />}
      <button className={s.primary} disabled={busy}>{decision === "reject" ? reject : t("confirm")}</button>
    </>}
  </form>;
}

type ReceiptLinksProps = BatchProps & { link: (id: string) => string };

type HoldProps = ReceiptLinksProps & { turn: (page: number) => void };

function HoldLinks({ batch, flow, focus, link, busy, turn, holds, single }: HoldProps & {
  holds: NonNullable<Batch["receipts"]>["holds"]; single?: boolean;
}) {
  const t = useTranslations("world");
  const locale = useLocale();
  const count = useFormatter().number;
  return <>
    {holds.items.map(lot => <a key={lot.id} className={s.hold}
      href={lot.id === batch.id && focus.kind === "batch" ? "#world-hold" : link(lot.id)}>
      <span className={s.grow}>
        {lot.id === batch.id ? t("finalLot") : lot.label}
        <LotReference batchId={lot.id} />
        <strong>{count(lot.units)} {single ? t("held") : flow.unit} · {flow.stages[lot.stage].name}</strong>
        <small dir="auto">{holdQuestion(locale, { ...lot, unit: flow.unit, minYield: flow.stages[lot.stage].minYield })}</small>
      </span>
      <ChevronRight size={16} aria-hidden/>
    </a>)}
    {holds.pages > 1 && <div className={s.row}>
      {holds.page > 1 && <button aria-disabled={busy} onClick={() => turn(holds.page - 1)}>{t("prevHolds")}</button>}
      {holds.page < holds.pages && <button aria-disabled={busy} onClick={() => turn(holds.page + 1)}>{t("nextHolds")}</button>}
    </div>}
  </>;
}

function StockBalance(props: HoldProps) {
  const t = useTranslations("world");
  const when = new Intl.DateTimeFormat(useLocale(), dateOptions);
  const count = useFormatter().number;
  const { batch, flow, link } = props;
  if (!batch.receipts || !batch.expectedUnits) return null;
  const { balance: stock, holds } = batch.receipts;
  const next = stock.nextShipment;
  const untracked = stock.shipped - stock.delivered - stock.inTransit;
  const held = stock.holds.reduce((total, row) => total + row.count, 0);
  return <section className={s.balance} aria-label={t("stock")}>
    <h4>{t("stockFrom", { supplier: batch.supplier })}</h4>
    <small>{t("arrivedPart", { count: count(batch.expectedUnits - stock.due), expected: count(batch.expectedUnits), unit: flow.unit })}</small>
    {held > 1 && stock.holds.map(row => <strong className={s.heldTotal} key={row.stage}>
      {count(row.units)} {t("held")} · {flow.stages[row.stage].name}
    </strong>)}
    <HoldLinks {...props} holds={holds} single={held === 1} />
    <dl>
      {stock.active.map(row => <div key={row.stage}><dt>{flow.stages[row.stage].name}</dt><dd>{count(row.units)}</dd></div>)}
      <div><dt>{t("shipped")}</dt><dd>{count(stock.shipped)}</dd></div>
      <div><dt>{t("lost")}</dt><dd>{count(stock.scrap)}</dd></div>
      <div><dt>{t("due")}</dt><dd>{count(stock.due)}</dd></div>
    </dl>
    {stock.shipped > 0 && <div className={s.shipments}>
      <h4>{t("sent", { units: count(stock.shipped) })}</h4>
      <dl>
        <div><dt>{t("delivered")}</dt><dd>{count(stock.delivered)}</dd></div>
        <div><dt>{t("transit")}</dt><dd>{count(stock.inTransit)}</dd></div>
        {untracked > 0 && <div><dt>{t("noTrack")}</dt><dd>{count(untracked)}</dd></div>}
      </dl>
      {next && <a href={next.id === batch.id ? "#world-shipment" : link(next.id)}>
        <span className={s.grow}>
          {next.label}
          <LotReference batchId={next.id} />
          <strong>{count(next.units)} {flow.unit} {t("to")} {next.destination}</strong>
          {next.carrier && <small>{next.carrier}</small>}
          <small>{t("arrive")} · <time dateTime={next.eta}>{when.format(new Date(next.eta))}</time></small>
        </span>
        <ChevronRight size={16} aria-hidden/>
      </a>}
    </div>}
  </section>;
}

function PartialReceipts(props: ReceiptLinksProps) {
  const statusLabel = useBatchStatus();
  const t = useTranslations("world");
  const when = new Intl.DateTimeFormat(useLocale(), dateOptions);
  const count = useFormatter().number;
  const { batch, flow, receiptPage, changeReceipts, busy, link } = props;
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<{ page: number; holdPage?: number }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ trigger: Element | null; number: number } | null>(null);
  const page = receiptPage && batch.receipts?.page === receiptPage ? batch.receipts : undefined;
  const preview = !page && batch.status !== "held" ? deliveryHolds(batch) : undefined;
  useEffect(() => {
    const request = pendingFocus.current;
    if (loading || !request || request.number !== (failed?.page ?? page?.page ?? receiptPage)) return;
    pendingFocus.current = null;
    if (document.activeElement !== request.trigger && document.activeElement !== document.body) return;
    const target = failed ? retry.current : heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [loading, failed, page?.page, receiptPage]);
  async function change(number?: number, holdPage?: number) {
    if (!changeReceipts || loading || busy) return;
    const trigger = document.activeElement;
    setLoading(true);
    const ok = await changeReceipts(number, holdPage ?? page?.holds.page);
    pendingFocus.current = number ? { trigger, number } : null;
    setLoading(false);
    setFailed(!ok && number ? { page: number, holdPage } : undefined);
  }
  if (batch.sourceBatchId && !preview && !failed) return null;
  return <div className={s.receipts}>
    {preview && preview.units > 0 && <section className={s.balance} aria-label={t("siblings")}>
      <h3 ref={heading} tabIndex={-1}>{t("siblings")} · {count(preview.units)} {flow.unit}</h3>
      <small>{t("sameDelivery")} · {batch.supplier}</small>
      {preview.pages > 1 && <small>{t("holdsPage", { page: preview.page, pages: preview.pages })}</small>}
      <HoldLinks {...props} holds={preview} busy={busy || loading} turn={n => change(1, n)} />
    </section>}
    {!batch.sourceBatchId && <button aria-expanded={!!page} aria-disabled={loading || busy} onClick={() => change(page ? undefined : 1)}>
      {page ? t("hideParts") : t("viewParts")}
    </button>}
    {loading && <small role="status">{t("loadingParts")}</small>}
    {failed && <div className={s.warning}>
      <span role="alert">{t(failed.holdPage ? "failHolds" : "failParts", { page: failed.holdPage ?? failed.page })}</span>
      <button ref={retry} aria-disabled={loading || busy} onClick={() => change(failed.page, failed.holdPage)}>
        {failed.holdPage ? t("retryHolds") : t("retryParts")}
      </button>
    </div>}
    {page && <>
      <h3 ref={heading} tabIndex={-1}>{t("partPage", { page: page.page })}
        {page.holds.pages > 1 && <small>{t("holdsPage", { page: page.holds.page, pages: page.holds.pages })}</small>}
      </h3>
      <StockBalance {...props} busy={busy || loading} turn={n => change(page.page, n)} />
      {page.items.map(item => <a key={item.id} href={link(item.id)}>
        <span className={s.grow}>{item.label}
          <LotReference batchId={item.id} />
          <small><time dateTime={item.at}>{when.format(new Date(item.at))}</time> · {t("received", { count: count(item.received), unit: flow.unit })}</small>
          <strong data-loss={!!item.scrap || undefined}>
            {statusLabel(flow, item, true)}
            {(item.status === "active" || item.status === "held") && ` · ${flow.stages[item.stage].name}`}
            {item.scrap > 0 && ` · ${count(item.units)} ${t("of")} ${count(item.received)} · ${t("lostQty", { units: count(item.scrap) })}`}
          </strong>
        </span>
        <ChevronRight size={16} />
      </a>)}
      <div className={s.row}>
        {page.page > 1 && <button aria-disabled={loading || busy} onClick={() => change(page.page - 1)}>{t("older")}</button>}
        {page.more && <button aria-disabled={loading || busy} onClick={() => change(page.page + 1)}>{t("newer")}</button>}
      </div>
    </>}
  </div>;
}

function ReceiptLinks(props: BatchProps) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const { batch, flow, base, flowPage = 1 } = props;
  const link = (id: string) => `${base}/world?batchId=${encodeURIComponent(id)}&flowPage=${flowPage}`;
  if (batch.sourceBatchId && base) return <>
    {batch.status === "active" && batch.sourceDue !== undefined &&
      <small>{t("due")} · {count(batch.sourceDue)} {flow.unit}</small>}
    <a href={link(batch.sourceBatchId)}>{t("source")}</a>
    {props.changeReceipts && <PartialReceipts {...props} link={link} />}
  </>;
  const last = batch.latestReceiptBatchId;
  const stock = last && base && <>
    <a href={link(last)}>{t("lastReceipt")}</a>
    {props.changeReceipts && <PartialReceipts {...props} link={link} />}
  </>;
  if (batch.status === "incoming" || !batch.expectedUnits || batch.expectedUnits <= batch.received) return stock ?? null;
  return <div className={s.block}>
    <small className={s.eyebrow}>{t("inbound")} · {batch.supplier}</small>
    <strong>{t("allReceived", { expected: count(batch.expectedUnits), unit: flow.unit })}</strong>
    <small>{t("finalReceived", { earlier: count(batch.expectedUnits - batch.received), final: count(batch.received) })}</small>
    {stock}
  </div>;
}

function DeliveryProofForm({ batch, flow, busy, send }: BatchProps) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!editing) return <button type="button" ref={trigger} className={s.primary} disabled={busy}
    onClick={() => setEditing(true)}>{t("recordProof")}</button>;

  return <form className={s.decision} onInput={e => validateText(e, t("required"))} onSubmit={event => {
    event.preventDefault();
    if (busy) return;
    const note = new FormData(event.currentTarget).get("note");
    void send({ kind: "recordDeliveryProof", batchId: batch.id, version: batch.version, note }, t("proofSaved"));
  }}>
    <label>{t("proofLabel")}
      <textarea autoFocus required name="note" rows={3} maxLength={400} disabled={busy}
        aria-describedby="proof-scope" placeholder={t("proofExample")} />
    </label>
    <div id="proof-scope">
      <LotReference batchId={batch.id} />
      <small>{t("proofScope", { lot: batch.label })}</small>
    </div>
    <div className={s.row}>
      <button type="submit" className={s.primary} disabled={busy}>
        {t("confirmAll", { amount: count(batch.units) + " " + flow.unit })}
      </button>
      <button type="button" className={s.link} disabled={busy} onClick={() => {
        setEditing(false);
        requestAnimationFrame(() => trigger.current?.focus());
      }}>{t("cancel")}</button>
    </div>
  </form>;
}

function UntrackedShipment(props: BatchProps) {
  const { batch, data, flow, go } = props;
  const t = useTranslations("world");
  const count = useFormatter().number;
  const when = new Intl.DateTimeFormat(useLocale(), dateOptions);
  const stage = flow.stages[batch.stage];
  const role = data.roles.find(item => item.id === stage.roleId && item.circleId === stage.circleId);
  const proof = batch.proofRecordedAt;
  const sent = batch.events.at(proof ? -2 : -1);
  return <div className={s.block} data-untracked-shipment>
    <h3>{t(proof ? "proofSaved" : "receiptPending")}</h3>
    <p>{t("shipped")} {count(batch.units)} {flow.unit}{sent?.version === batch.version - (proof ? 1 : 0) && <>
      {" · "}<time dateTime={sent.at}>{when.format(new Date(sent.at))}</time>
    </>}</p>
    {proof ? <>
      {batch.deliveryProofNote && <p dir="auto">{batch.deliveryProofNote}</p>}
      <small>{t("proofAt")} · <time dateTime={proof}>{when.format(new Date(proof))}</time></small>
    </> : <>
      {batch.untrackedDispatchAt && <DeliveryProofForm key={batch.id} {...props} />}
      <small>{t("askProof")}</small>
    </>}
    {role ? <button type="button" className={s.link} onClick={() => go("role", role.id)}>
      {t("dispatchContacts")} · {role.name} <ChevronRight size={15} />
    </button> : stage.circleId && !stage.roleId
      ? <button type="button" className={s.link} onClick={() => go("circle", stage.circleId)}>{owner(data, stage)}</button>
      : <small>{stage.roleId ? t("missingDispatch") : owner(data, stage)}</small>}
    <BatchFocusLink {...props} />
  </div>;
}

function ClientReply({ batch, flow, send, busy, focusEnabled, base }: BatchProps) {
  const day = useTranslations("memberDay");
  const t = useTranslations("world");
  const [version, setVersion] = useState<number>();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLSelectElement>(null);
  const changed = version !== batch.version;

  function close() {
    setVersion(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  useEffect(() => {
    // The server verified this exact command after its response was lost.
    if (version !== undefined && batch.confirmedVersion === version + 1) close();
  }, [version, batch.confirmedVersion]);

  const reply = batch.serviceResult?.clientReply;
  if (version === undefined) return <>
    {reply?.decision === "changes" && focusEnabled && base &&
      <small>{day("clientNext", { action: day("followReply", { version: batch.version }) })}</small>}
    <button ref={trigger} disabled={busy} className={batch.serviceResult?.clientReply ? undefined : s.primary}
      onClick={() => { setVersion(batch.version); requestAnimationFrame(() => field.current?.focus()); }}>
      {day(batch.serviceResult?.clientReply ? "clientAnother" : "clientRecord")}
    </button>
  </>;

  return <form className={s.decision} data-client-response onInput={e => validateText(e, t("required"))}
    onSubmit={async event => {
      event.preventDefault();
      if (busy || changed) return;
      const form = new FormData(event.currentTarget);
      const result = await send({ kind: "recordClientReply", batchId: batch.id, version,
        decision: form.get("decision"), note: form.get("note") }, day("clientSaved"));
      if (result) close();
    }}>
    {changed && <div role="alert">{day("clientChanged")}</div>}
    <label>{day("clientDecision", { client: batch.supplier })}
      <select required name="decision" defaultValue="" disabled={busy || changed} ref={field}>
        <option value="">{day("clientChoose")}</option>
        <option value="accepted">{day("clientAccepted")}</option>
        <option value="changes">{day("clientChanges")}</option>
        <option value="update">{day("clientUpdate")}</option>
      </select>
    </label>
    <label>{day("clientNote")}
      <textarea required name="note" rows={3} maxLength={400} disabled={busy || changed} placeholder={day("clientExample")} />
    </label>
    <small>{day("clientScope", { stage: flow.stages[batch.stage].name })}</small>
    <div className={s.row}>
      {changed ? <button key="review" type="button" className={s.primary} disabled={busy} onClick={() => {
        setVersion(batch.version);
        requestAnimationFrame(() => field.current?.focus());
      }}>{day("clientReview")}</button> :
        <button key="save" type="submit" className={s.primary} disabled={busy}>{day("clientSave")}</button>}
      <button type="button" className={s.link} disabled={busy} onClick={close}>{t("cancel")}</button>
    </div>
  </form>;
}

function BatchFollowUps({ batch, base, data, focusEnabled, flow }: BatchProps) {
  const t = useTranslations("world");
  if (!base || (!batch.followUps?.length && !batch.shortages?.length && !focusEnabled)) return null;
  const canInvestigate = focusEnabled && (batch.canReviewDelivery || (batch.untrackedDispatchAt && batch.proofRecordedAt));
  return <div className={s.divider} data-batch-follow-ups>
    <ShipmentShortage base={base} workspaceId={data.workspace.id} memberId={data.viewer.id} batchId={batch.id}
      label={batch.label} unit={flow.unit} shipped={canInvestigate ? batch.units : undefined} investigations={batch.shortages} />
    {!!batch.followUps?.length && <BatchWorkLinks base={base} items={batch.followUps} heading="h3" />}
    {focusEnabled && batch.serviceResult?.clientReply && <ReplyFollowUp base={base} workspaceId={data.workspace.id}
      memberId={data.viewer.id} batchId={batch.id} replyVersion={batch.serviceResult.clientReply.version} />}
    {focusEnabled && <details>
      <summary>{t(batch.serviceResult?.clientReply ? "generalFollowUp" : "followUp")}</summary>
      <OwnWork base={base} workspaceId={data.workspace.id} memberId={data.viewer.id} batchId={batch.id} />
    </details>}
  </div>;
}

function BatchDetails(props: BatchProps) {
  const statusLabel = useBatchStatus();
  const t = useTranslations("world");
  const day = useTranslations("memberDay");
  const locale = useLocale();
  const count = useFormatter().number;
  const { batch, flow } = props;
  const service = flow.finish === "complete";
  const stage = flow.stages[batch.stage];
  const transit = inTransit(batch);
  const closed = !transit && (batch.status === "shipped" || batch.status === "rejected");
  const untracked = !service && batch.status === "shipped" && batch.delivery?.direction !== "outbound";
  if (!untracked && props.focus.kind === "delivery" && batch.delivery?.direction === "inbound" && !transit) return <>
    <small className={s.eyebrow}>{t("inbound")} · {t("receivedStatus")}</small>
    <h2 tabIndex={-1}>{batch.label}</h2>
    <LotReference batchId={batch.id} />
    <p>{t("atStage", { count: count(batch.received), unit: flow.unit, stage: batch.delivery.destination })}</p>
    <Shipment {...props} />
    <ReceiptLinks {...props} />
  </>;
  return <>
    <small className={s.eyebrow}>{closed || transit ? statusLabel(flow, batch)
      : `${stage.name} · ${batch.stage + 1} ${t("of")} ${flow.stages.length}`}</small>
    <h2 tabIndex={-1}>{batch.label}</h2>
    {!service && <LotReference batchId={batch.id} />}
    {service ? <p>{t("requestedBy")} {batch.supplier}{batch.received > 1 && ` · ${count(batch.units)} ${t("of")} ${count(batch.received)} ${flow.unit}`}</p>
      : batch.status === "incoming" && batch.expectedUnits && batch.expectedUnits > batch.units
      ? <p>{t("arrivedPart", { count: count(batch.expectedUnits - batch.units), expected: count(batch.expectedUnits), unit: flow.unit })} · <strong>{t("duePart", { count: count(batch.units) })}</strong></p>
      : batch.status === "incoming" ? <p>{t("dueAt", { count: count(batch.units), unit: flow.unit, stage: stage.name })}</p>
      : batch.delivery?.direction === "outbound" ? <p>{count(batch.units)} {flow.unit} {t("from")} <bdi>{batch.supplier}</bdi> · {flow.output}</p>
      : batch.expectedUnits && batch.expectedUnits > batch.received
        ? <p>{count(batch.units)} {flow.unit} {t("lastPart")}</p>
        : <p>{count(batch.units)} {t("of")} {count(batch.received)} {flow.unit} {t("from")} {batch.supplier}</p>}
    {batch.scrap > 0 && <small className={s.muted}>
      {t(service ? "incomplete" : "loss", { units: count(batch.scrap), unit: flow.unit })}
    </small>}
    {batch.stockDecision && <div className={s.block}>
      <h3>{day(batch.stockDecision.kind === "release" ? "stockReleased" : "stockRework")}</h3>
      <p dir="auto">{batch.stockDecision.note}</p>
    </div>}
    {batch.assignedStock && <BatchFocusLink {...props} />}
    {service && batch.serviceResult && <div className={s.block} data-service-result>
      <h3>{day("completedInternally")}</h3>
      <time dateTime={batch.serviceResult.completedAt}>
        {new Intl.DateTimeFormat(locale, dateOptions).format(new Date(batch.serviceResult.completedAt))}
      </time>
      <ServiceResultNotes result={batch.serviceResult} stage={stage.name} base={props.base} canFollowUp={props.focusEnabled}
        workspaceId={props.data.workspace.id} memberId={props.data.viewer.id} batchId={batch.id} />
      <BatchFocusLink {...props} />
    </div>}
    {service && batch.clientReplyAt && !batch.serviceResult && <div className={s.block} data-client-desk tabIndex={-1}>
      <ClientReplyNotice recordedAt={batch.clientReplyAt} version={batch.version} />
      <p>{day("askClientDesk")}</p>
      <Responsibility {...props} stage={stage} clientRequest={{ id: batch.id, version: batch.version }} />
    </div>}
    {service && !closed && <>
      {batch.requestedChange && <div className={s.block}>
        <h3>{day("reviewChange")}</h3>
        <p dir="auto">{batch.requestedChange}</p>
      </div>}
      {(batch.serviceUpdate || batch.requestedChange) && <div className={s.block} data-service-update={batch.serviceUpdate?.kind ?? "handoff"}>
        <h3>{day(batch.serviceUpdate?.kind === "returned" ? "changesRequested" : "handoffNoteLabel")}</h3>
        <p dir="auto">{batch.serviceUpdate?.note ?? day("missingHandoff")}</p>
      </div>}
      {!batch.question && <BatchFocusLink {...props} />}
    </>}
    {untracked ? <UntrackedShipment {...props} /> : batch.delivery && <Shipment {...props} />}
    <ReceiptLinks {...props} />
    {batch.question && <div id="world-hold" tabIndex={-1} className={s.warning}>
      <h3>{t(batch.proposedUnits === null ? "paused" : service ? "below" : "yield")}</h3>
      <p dir="auto">{holdQuestion(locale, { ...batch, unit: flow.unit, minYield: stage.minYield })}</p>
      <BatchFocusLink {...props} />
    </div>}
    {batch.canAct && !transit && !closed && (batch.status === "held" ? <Resolve {...props} /> : <Advance {...props} />)}
    {!closed && <div className={s.divider}>
      <Responsibility {...props} stage={stage} />
    </div>}
  </>;
}

function RecentActivity({ batch, open, base, flowPage = 1 }: BatchProps & { open?: boolean }) {
  const t = useTranslations("world");
  const when = new Intl.DateTimeFormat(useLocale(), dateOptions);
  return <details className={s.divider} open={open}>
    <summary>{t("history")}</summary>
    <div className={s.stack}>
      {batch.events.slice().reverse().map(event => <div key={event.version}>
        <small className={s.muted}><time dateTime={event.at}>{when.format(new Date(event.at))}</time></small>
        <p dir="auto">{event.summary}</p>
        {event.receiptBatchId && base &&
          <a href={`${base}/world?batchId=${encodeURIComponent(event.receiptBatchId)}&flowPage=${flowPage}`}>{t("seeReceipt")}</a>}
      </div>)}
    </div>
  </details>;
}

function BatchList({ data, flow, go, focus }: RouteProps) {
  const t = useTranslations("world");
  const statusLabel = useBatchStatus();
  const service = flow.finish === "complete";
  const stage = focus.kind === "stage" ? focus.stage : undefined;
  const here = (b: Batch) => b.flowId === flow.id && (stage === undefined || stage === b.stage);
  const batches = data.batches.filter(here);
  const trips = [...visibleBatches(data).values()].filter(here).filter(inTransit)
    .sort((a, b) => a.delivery.eta.localeCompare(b.delivery.eta));
  const open = batches.filter(b => b.status === "held" || b.status === "active")
    .sort((a, b) => Number(!!b.question) - Number(!!a.question));
  const completed = batches.filter(b => (b.status === "shipped" || b.status === "rejected") && !inTransit(b));
  const expected = flow.totals.stages.reduce((sum, item, i) =>
    sum + (stage === undefined || stage === i ? item.active + item.held : 0), 0);
  const heldElsewhere = flow.totals.stages.reduce((sum, item, i) =>
    sum + (stage === undefined || stage === i ? item.held : 0), 0) - open.filter(b => b.status === "held").length;
  function row(b: Batch) {
    const label = b.status === "active" ? flow.stages[b.stage].name : statusLabel(flow, b, true);
    if (service) return { kind: "batch", id: b.id, name: b.label, detail: `${b.supplier} · ${label}`, question: !!b.question };
    return { kind: "batch", id: b.id, name: b.label, lotRef: lotReference(b.id),
      detail: `${count(b.units)} ${flow.unit} · ${label}`, question: !!b.question };
  }
  return <div className={s.stack}>
    {trips.length > 0 && <>
      <h3>{t("transit")}</h3>
      <Rows entries={trips.map(b => {
        const route = b.status === "incoming" ? `From ${b.supplier}` : `To ${b.delivery.destination}`;
        return { kind: "delivery", id: b.id, name: b.label, lotRef: lotReference(b.id),
          detail: `${route}\n${loadDetails(b, flow.unit)}\nETA ${when.format(new Date(b.delivery.eta))}` };
      })} go={go} size={3} />
    </>}
    {data.hasMoreDeliveries && flow.finish !== "complete" && <small>More deliveries may be on other batch pages.</small>}
    <h3>{service ? "Open requests" : "Open batches"}</h3>
    <Rows entries={open.map(row)} go={go} size={5} />
    {!expected && <p className={s.muted}>{service ? "No open requests here." : "No open batches here."}</p>}
    {expected > open.length && <small className={s.muted}>
      {count(expected - open.length)} on other pages{heldElsewhere > 0 && ` · ${count(heldElsewhere)} held`}.
    </small>}
    {completed.length > 0 && <details>
      <summary>{service ? "Closed requests" : "Closed batches"} · {completed.length}</summary>
      <Rows entries={completed.map(row)} go={go} size={5} />
    </details>}
  </div>;
}

function Route(props: RouteProps) {
  const { flow, focus, data, go } = props;
  const index = focus.kind === "stage" ? focus.stage : undefined;
  const stage = index === undefined ? undefined : flow.stages[index];
  const { received, shipped, inProgress, scrap } = flow.totals;
  const here = index === undefined ? undefined : flow.totals.stages[index];
  return <>
    {stage && index !== undefined && <small className={s.eyebrow}>Stage {index + 1} of {flow.stages.length}</small>}
    <h2>{stage?.name ?? flow.title}</h2>
    {stage && here ? <p className={s.muted}>{stage.minYield ? `Minimum yield ${stage.minYield}% · ` : ""}
      {flow.finish === "complete" && here.units === 1 ? "1 request" : `${count(here.units)} ${flow.unit}`} here</p>
      : <div className={s.block}>
        <small className={s.eyebrow}>Output</small>
        <h3>{flow.output}</h3>
        <p>{count(shipped)} of {count(received)} {flow.unit} {flow.finish === "complete" ? "completed" : "shipped"}</p>
        <small className={s.muted}>{count(inProgress)} in progress · {count(scrap)} lost</small>
      </div>}
    <div className={s.row}>
      {flow.canReceive && (!stage || index === 0) && <button type="button" className={s.primary} onClick={() => go("receive", flow.id)}>
        <Plus size={16} /> {flow.finish === "complete" ? "Add request" : "Receive batch"}
      </button>}
      {!stage && <button type="button" className={s.link} onClick={() => go("network", flow.id)}>
        <MapPinned size={16} /> Show on map
      </button>}
    </div>
    <BatchList {...props} />
    <div className={s.divider}>
      {stage ? <Responsibility {...props} stage={stage} /> : <div className={s.stack}>
        <h3>Stages</h3>
        {flow.stages.map((step, i) => {
          const { active, held } = flow.totals.stages[i];
          return <button type="button" key={i} className={s.item} onClick={() => go("stage", flow.id, i)}>
            <span className={s.grow}><strong>{i + 1}. {step.name}</strong><br />
              <small className={s.muted}>{owner(data, step)}</small>
            </span>
            {(held > 0 || active > 0) && <small className={held ? s.warning : s.tag}>{held ? `${held} held` : active}</small>}
            <ChevronRight size={16} />
          </button>;
        })}
      </div>}
    </div>
  </>;
}

export function Operations(props: PanelProps) {
  const { data, focus, go } = props;
  if (focus.kind === "create" && data.canCreate) return <CreateFlow {...props} />;
  const batch = focus.kind === "batch" || focus.kind === "delivery" ? visibleBatches(data).get(focus.id) : undefined;
  const flow = data.flows.find(f => f.id === (batch?.flowId ?? focus.id));
  if (flow && batch) {
    const details = { ...props, flow, batch };
    const closed = !inTransit(batch) && (batch.status === "shipped" || batch.status === "rejected");
    return <>
      {/* Keep desk drafts across updates. Active operations still reset on each revision. */}
      <BatchDetails key={batch.serviceResult ? `result-${batch.id}` : `${batch.id}-${batch.version}`} {...details} />
      {batch.serviceResult && <ClientReply key={`reply-${batch.id}`} {...details} />}
      <BatchFollowUps key={batch.id} {...details} />
      <RecentActivity key={`history-${batch.id}`} {...details} open={closed} />
    </>;
  }
  if (flow && focus.kind === "receive" && flow.canReceive) return <Receive key={flow.id} {...props} flow={flow} />;
  if (flow) return <Route key={`${flow.id}-${focus.stage}`} {...props} flow={flow} />;
  return <>
    <h2>Unavailable here</h2>
    <p className={s.muted}>This record may have moved to another page or changed access.</p>
    <button type="button" className={s.link} onClick={() => go("home")}>View organization</button>
  </>;
}
