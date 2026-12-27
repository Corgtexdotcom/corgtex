"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { OwnWork } from "@/components/OwnWork";
import {
  ArrowDown, ArrowRight, ArrowUp, ChevronRight, CirclePause, MapPinned, MessageCircle, Plus, Trash2,
} from "lucide-react";
import { deliveryHolds, loadDetails, outboundSummary, untrackedStatus, visibleBatches } from "./company";
import { stageResponsibility, type PanelProps } from "./model";
import { BatchFocusLink, DeliveryFields, formatUnits as count, inTransit, readArrival, readDispatch, Shipment, TrackingOption } from "./Shipping";
import { Rows } from "./View";
import s from "./world.module.css";

type Data = PanelProps["data"];
type Flow = Data["flows"][number];
type Stage = Flow["stages"][number];
type Batch = Data["batches"][number];
type RouteProps = PanelProps & { flow: Flow };
type BatchProps = RouteProps & { batch: Batch };
const when = new Intl.DateTimeFormat("en", {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const status = { incoming: "Inbound", active: "In progress", held: "On hold", shipped: "Shipped", rejected: "Rejected" };
const finalLabel = (flow: Flow) => flow.finish === "complete" ? "Complete" : "Ship";
function statusLabel(flow: Flow, batch: Pick<Batch, "status" | "delivery">) {
  if (batch.status === "shipped" && flow.finish === "complete") return "Completed";
  if (batch.delivery && !batch.delivery.arrivedAt) return batch.status === "incoming" ? "Inbound · On the way" : "Outbound · On the way";
  if (batch.delivery?.direction === "outbound" && batch.delivery.arrivedAt) return "Delivered";
  if (batch.status === "shipped") return untrackedStatus;
  return status[batch.status];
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

function validateText(event: FormEvent<HTMLFormElement>) {
  const field = event.target;
  if ((field instanceof HTMLInputElement && field.type === "text" || field instanceof HTMLTextAreaElement) && field.required) {
    field.setCustomValidity(field.value.trim() ? "" : "Enter a value.");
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
  const [incoming, setIncoming] = useState(false);
  const service = flow.finish === "complete";
  async function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const timing = incoming ? readArrival(event.currentTarget) : {};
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
        <button type="button" aria-pressed={incoming} onClick={() => setIncoming(true)}>On the way</button>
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

function Responsibility({ stage, data, go, contactHolder }: Pick<PanelProps, "data" | "go" | "contactHolder"> & { stage: Stage }) {
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(5);
  const circle = data.circles.find(c => c.id === stage.circleId);
  const { role, members } = stageResponsibility(data.roles, stage);
  const people = data.people.filter(p => members.has(p.id) && p.id !== data.viewer.id && p.name.toLowerCase().includes(search.toLowerCase()));
  return <div className={s.stack}>
    <h3>Responsible</h3>
    {circle ? <button type="button" className={s.link} onClick={() => role ? go("role", role.id) : go("circle", circle.id)}>
      {circle.name}{role ? ` · ${role.name}` : ""} <ChevronRight size={15} />
    </button> : <p>{owner(data, stage)}</p>}
    {!stage.roleId && people.length > 0 && <small className={s.muted}>Shared stage · Message a colleague directly</small>}
    {members.size > 5 && <input type="search" value={search} onChange={e => setSearch(e.target.value)}
      placeholder="Find a colleague" aria-label="Find an owner" />}
    {people.slice(0, limit).map(person => <button key={person.id} className={s.item}
      onClick={() => role ? contactHolder(role, person.id) : go("person", person.id)}>
      <MessageCircle size={15} /> {person.name}
    </button>)}
    {people.length > limit && <button className={s.link} onClick={() => setLimit(limit + 5)}>Show more</button>}
    {circle && !members.size && <small className={s.muted}>No current role holders visible. A workspace admin can act here.</small>}
  </div>;
}

function Advance({ batch, flow, busy, send }: BatchProps) {
  const [units, setUnits] = useState(String(batch.units));
  const [note, setNote] = useState("");
  const service = flow.finish === "complete";
  const [asking, setAsking] = useState(false);
  const amount = Number(units);
  const next = flow.stages[batch.stage + 1];
  const minimum = flow.stages[batch.stage].minYield ?? 0;
  const valid = Number.isInteger(amount) && amount > 0 && amount <= batch.units;
  const pause = valid && amount * 10_000 < batch.units * Math.round(minimum * 100);
  const move = next ? `Move to ${next.name}` : service && batch.units === 1 ? "Complete request"
    : `${finalLabel(flow)} ${valid ? count(amount) : ""} ${flow.unit}`;
  const ref = { batchId: batch.id, version: batch.version };
  if (asking) return <form onInput={validateText} onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void send({ ...ref, kind: "hold", question: form.get("question") }, service ? "Request on hold" : "Batch on hold");
  }}>
    <label>What needs a decision?<textarea required name="question" maxLength={400} rows={3} /></label>
    <div className={s.row}>
      <button className={s.primary} disabled={busy}>Put on hold</button>
      <button type="button" className={s.link} onClick={() => setAsking(false)}>Cancel</button>
    </div>
  </form>;
  return <form onInput={validateText} onSubmit={event => {
    event.preventDefault();
    const dispatch = readDispatch(event.currentTarget);
    if (!dispatch) return;
    const success = service ? (next ? "Request moved" : "Request completed") : next ? "Batch moved" : "Batch shipped";
    void send({ ...ref, kind: "advance", units: amount, ...dispatch, ...(note.trim() && { note: note.trim() }) },
      pause ? "Held for review" : success);
  }}>
    {(!service || batch.units > 1) && <label>Output in {flow.unit}
      <input type="number" inputMode="numeric" required min="1" max={batch.units} value={units} onChange={e => setUnits(e.target.value)} />
    </label>}
    {service && next && (!pause || note) && <label>Handoff note for {next.name} (optional)
      <textarea name="note" maxLength={400} rows={2} value={note} onChange={e => setNote(e.target.value)}
        placeholder={batch.serviceUpdate?.kind === "returned" ? "What changed?" : "What should the next person know?"} />
      <small>Visible to everyone who can read this request.</small>
    </label>}
    {pause ? <small className={s.warning}>{service ? `Below the ${minimum}% minimum. This pauses the request for review.`
      : `Below ${minimum}% yield. This pauses the batch for review before any loss is recorded.`}</small>
      : valid && amount < batch.units && <small className={s.warning}>{count(batch.units - amount)} {flow.unit} will be recorded as lost.</small>}
    {minimum > 0 && !pause && <small className={s.muted}>Minimum yield {minimum}%</small>}
    {!next && flow.finish !== "complete" && <TrackingOption paused={pause} />}
    <button className={s.primary} disabled={busy || !valid || (pause && !!note.trim())}>{pause ? "Report for review" : move} <ArrowRight size={16} /></button>
    {note.trim() ? <small>Clear your handoff note to put this request on hold.</small> :
      <button type="button" className={s.link} onClick={() => setAsking(true)}><CirclePause size={15} /> Hold for a decision</button>}
  </form>;
}

function Resolve({ batch, flow, busy, send }: BatchProps) {
  const [decision, choose] = useState<"release" | "rework" | "reject">();
  const service = flow.finish === "complete";
  const next = flow.stages[batch.stage + 1];
  const previous = flow.stages[Math.max(0, batch.stage - 1)];
  const release = batch.proposedUnits === null ? "Resume at this stage."
    : `${next ? "Send" : finalLabel(flow)} ${count(batch.proposedUnits)} ${flow.unit}${next ? ` to ${next.name}` : ""} and record ${count(batch.units - batch.proposedUnits)} lost.`;
  const options = [
    ["release", batch.proposedUnits === null ? "Resume" : "Accept loss", release],
    ["rework", service ? "Request changes" : "Rework", service
      ? (batch.stage ? `Return this request to ${previous.name} with your note.` : `Keep this request at ${previous.name} with your note.`)
      : `Return ${count(batch.units)} ${flow.unit} to ${previous.name}.`],
    ["reject", "Reject", service ? "Close this request without completing the remaining work."
      : `Close this batch and record all remaining ${count(batch.units)} ${flow.unit} as lost.`],
  ] as const;
  const selected = options.find(option => option[0] === decision);
  return <form onInput={validateText} onSubmit={event => {
    event.preventDefault();
    if (!decision) return;
    const note = new FormData(event.currentTarget).get("note");
    const dispatch = readDispatch(event.currentTarget);
    if (!dispatch) return;
    void send({ kind: "resolve", batchId: batch.id, version: batch.version, decision, note, ...dispatch }, "Decision recorded");
  }}>
    <div className={s.row} role="group" aria-label="Resolve hold">
      {options.map(([key, label]) => <button type="button" key={key} aria-pressed={key === decision}
        className={key === decision ? s.primary : undefined} onClick={() => choose(key)}>{label}</button>)}
    </div>
    {selected && <>
      <p aria-live="polite">{selected[2]}</p>
      <label>{service && decision === "rework" ? "What needs to change?" : "Reason"}
        <textarea name="note" rows={2} required maxLength={400} />
        {service && <small>Visible to everyone who can read this request.</small>}
      </label>
      {decision === "release" && batch.proposedUnits !== null && !next && flow.finish !== "complete" && <TrackingOption />}
      <button className={s.primary} disabled={busy}>{decision === "reject" ? (service ? "Reject request" : "Reject batch") : "Confirm decision"}</button>
    </>}
  </form>;
}

type ReceiptLinksProps = BatchProps & { link: (id: string) => string };

type HoldProps = ReceiptLinksProps & { turn: (page: number) => void };

function HoldLinks({ batch, flow, focus, link, busy, turn, holds, single }: HoldProps & {
  holds: NonNullable<Batch["receipts"]>["holds"]; single?: boolean;
}) {
  return <>
    {holds.items.map(lot => <a key={lot.id} className={s.hold}
      href={lot.id === batch.id && focus.kind === "batch" ? "#world-hold" : link(lot.id)}>
      <span className={s.grow}>
        {lot.id === batch.id ? "Final receipt" : lot.label}
        <strong>{count(lot.units)} {single ? "on hold" : flow.unit} · {flow.stages[lot.stage].name}</strong>
        <small>{lot.question}</small>
      </span>
      <ChevronRight size={16} aria-hidden/>
    </a>)}
    {holds.pages > 1 && <div className={s.row}>
      {holds.page > 1 && <button aria-disabled={busy} onClick={() => turn(holds.page - 1)}>Previous holds</button>}
      {holds.page < holds.pages && <button aria-disabled={busy} onClick={() => turn(holds.page + 1)}>Next holds</button>}
    </div>}
  </>;
}

function StockBalance(props: HoldProps) {
  const { batch, flow, link } = props;
  if (!batch.receipts || !batch.expectedUnits) return null;
  const { balance: stock, holds } = batch.receipts;
  const next = stock.nextShipment;
  const untracked = stock.shipped - stock.delivered - stock.inTransit;
  const held = stock.holds.reduce((total, row) => total + row.count, 0);
  return <section className={s.balance} aria-label="Stock from this delivery">
    <h4>Stock from {batch.supplier}</h4>
    <small>{count(batch.expectedUnits - stock.due)} of {count(batch.expectedUnits)} {flow.unit} received</small>
    {held > 1 && stock.holds.map(row => <strong className={s.heldTotal} key={row.stage}>
      {count(row.units)} on hold · {flow.stages[row.stage].name}
    </strong>)}
    <HoldLinks {...props} holds={holds} single={held === 1} />
    <dl>
      {stock.active.map(row => <div key={row.stage}><dt>{flow.stages[row.stage].name}</dt><dd>{count(row.units)}</dd></div>)}
      <div><dt>Shipped</dt><dd>{count(stock.shipped)}</dd></div>
      <div><dt>Lost</dt><dd>{count(stock.scrap)}</dd></div>
      <div><dt>Due from supplier</dt><dd>{count(stock.due)}</dd></div>
    </dl>
    {stock.shipped > 0 && <div className={s.shipments}>
      <h4>Of the {count(stock.shipped)} shipped</h4>
      <dl>
        <div><dt>Delivered</dt><dd>{count(stock.delivered)}</dd></div>
        <div><dt>On the way</dt><dd>{count(stock.inTransit)}</dd></div>
        {untracked > 0 && <div><dt>Without tracking</dt><dd>{count(untracked)}</dd></div>}
      </dl>
      {next && <a href={next.id === batch.id ? "#world-shipment" : link(next.id)}>
        <span className={s.grow}>
          {next.label}
          <strong>{count(next.units)} {flow.unit} to {next.destination}</strong>
          {next.carrier && <small>{next.carrier}</small>}
          <small>ETA · <time dateTime={next.eta}>{when.format(new Date(next.eta))}</time></small>
        </span>
        <ChevronRight size={16} aria-hidden/>
      </a>}
    </div>}
  </section>;
}

function PartialReceipts(props: ReceiptLinksProps) {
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
    {preview && preview.units > 0 && <section className={s.balance} aria-label="Other stock on hold">
      <h3 ref={heading} tabIndex={-1}>Other stock on hold · {count(preview.units)} {flow.unit}</h3>
      <small>From the same delivery · {batch.supplier}</small>
      {preview.pages > 1 && <small>Holds · Page {preview.page} of {preview.pages}</small>}
      <HoldLinks {...props} holds={preview} busy={busy || loading} turn={n => change(1, n)} />
    </section>}
    {!batch.sourceBatchId && <button aria-expanded={!!page} aria-disabled={loading || busy} onClick={() => change(page ? undefined : 1)}>
      {page ? "Hide partial receipts" : "View partial receipts"}
    </button>}
    {loading && <small role="status">Checking receipts…</small>}
    {failed && <div className={s.warning}>
      <span role="alert">Couldn’t load {failed.holdPage ? "holds" : "receipts"} for page {failed.holdPage ?? failed.page}.</span>
      <button ref={retry} aria-disabled={loading || busy} onClick={() => change(failed.page, failed.holdPage)}>
        {failed.holdPage ? "Retry holds" : "Retry receipts"}
      </button>
    </div>}
    {page && <>
      <h3 ref={heading} tabIndex={-1}>Partial receipts · Page {page.page}
        {page.holds.pages > 1 && <small>Holds · Page {page.holds.page} of {page.holds.pages}</small>}
      </h3>
      <StockBalance {...props} busy={busy || loading} turn={n => change(page.page, n)} />
      {page.items.map(item => <a key={item.id} href={link(item.id)}>
        <span className={s.grow}>{item.label}
          <small><time dateTime={item.at}>{when.format(new Date(item.at))}</time> · {count(item.received)} {flow.unit} received</small>
          <strong data-loss={!!item.scrap || undefined}>
            {outboundSummary(item) ?? statusLabel(flow, item)}
            {(item.status === "active" || item.status === "held") && ` · ${flow.stages[item.stage].name}`}
            {item.scrap > 0 && ` · ${count(item.units)} of ${count(item.received)} · ${count(item.scrap)} lost`}
          </strong>
        </span>
        <ChevronRight size={16} />
      </a>)}
      <div className={s.row}>
        {page.page > 1 && <button aria-disabled={loading || busy} onClick={() => change(page.page - 1)}>Previous receipts</button>}
        {page.more && <button aria-disabled={loading || busy} onClick={() => change(page.page + 1)}>Next receipts</button>}
      </div>
    </>}
  </div>;
}

function ReceiptLinks(props: BatchProps) {
  const { batch, flow, base, flowPage = 1 } = props;
  const link = (id: string) => `${base}/world?batchId=${encodeURIComponent(id)}&flowPage=${flowPage}`;
  if (batch.sourceBatchId && base) return <>
    <a href={link(batch.sourceBatchId)}>View source delivery</a>
    {props.changeReceipts && <PartialReceipts {...props} link={link} />}
  </>;
  const last = batch.latestReceiptBatchId;
  const stock = last && base && <>
    <a href={link(last)}>Open latest partial receipt</a>
    {props.changeReceipts && <PartialReceipts {...props} link={link} />}
  </>;
  if (batch.status === "incoming" || !batch.expectedUnits || batch.expectedUnits <= batch.received) return stock ?? null;
  return <div className={s.block}>
    <small className={s.eyebrow}>Inbound · {batch.supplier}</small>
    <strong>All {count(batch.expectedUnits)} {flow.unit} received across this delivery</strong>
    <small>{count(batch.expectedUnits - batch.received)} received earlier · {count(batch.received)} in the final receipt</small>
    {stock}
  </div>;
}

function UntrackedShipment(props: BatchProps) {
  const { batch, data, flow, go } = props;
  const stage = flow.stages[batch.stage];
  const role = data.roles.find(item => item.id === stage.roleId && item.circleId === stage.circleId);
  const last = batch.events.at(-1);
  return <div className={s.block} data-untracked-shipment>
    <h3>Customer receipt unconfirmed</h3>
    <p>Shipped {count(batch.units)} {flow.unit}{last?.version === batch.version && <>
      {" · "}<time dateTime={last.at}>{when.format(new Date(last.at))}</time>
    </>}</p>
    <small>Ask the dispatch team for proof of delivery.</small>
    {role ? <button type="button" className={s.link} onClick={() => go("role", role.id)}>
      Find role holders · {role.name} <ChevronRight size={15} />
    </button> : stage.circleId && !stage.roleId
      ? <button type="button" className={s.link} onClick={() => go("circle", stage.circleId)}>{owner(data, stage)}</button>
      : <small>{stage.roleId ? "Role unavailable" : owner(data, stage)}</small>}
    <BatchFocusLink {...props} />
  </div>;
}

function BatchFollowUps({ batch, base, data, focusEnabled }: BatchProps) {
  if (!base || (!batch.followUps?.length && !focusEnabled)) return null;
  return <div className={s.divider} data-batch-follow-ups>
    {!!batch.followUps?.length && <>
      <h3>Recent follow-ups</h3>
      {batch.followUps.map(action => <a key={action.id}
        href={action.completed ? base + "/actions/" + encodeURIComponent(action.id) + "#completion"
          : base + "/world?action=" + encodeURIComponent(action.id)}>
        <span>{action.completed ? "View outcome" : "Open task"} · {action.title}</span>
        <ArrowRight size={15} aria-hidden />
      </a>)}
    </>}
    {focusEnabled && <details>
      <summary>Create follow-up</summary>
      <OwnWork base={base} workspaceId={data.workspace.id} memberId={data.viewer.id} batchId={batch.id} />
    </details>}
  </div>;
}

function BatchDetails(props: BatchProps) {
  const { batch, flow } = props;
  const service = flow.finish === "complete";
  const stage = flow.stages[batch.stage];
  const transit = inTransit(batch);
  const closed = !transit && (batch.status === "shipped" || batch.status === "rejected");
  const untracked = !service && batch.status === "shipped" && batch.delivery?.direction !== "outbound";
  if (!untracked && props.focus.kind === "delivery" && batch.delivery?.direction === "inbound" && !transit) return <>
    <small className={s.eyebrow}>Inbound · Received</small>
    <h2 tabIndex={-1}>{batch.label}</h2>
    <p>{count(batch.received)} {flow.unit} received at {batch.delivery.destination}</p>
    <Shipment {...props} />
    <ReceiptLinks {...props} />
  </>;
  return <>
    <small className={s.eyebrow}>{closed || transit ? statusLabel(flow, batch)
      : `${stage.name} · ${batch.stage + 1} of ${flow.stages.length}`}</small>
    <h2 tabIndex={-1}>{batch.label}</h2>
    {service ? <p>Requested by {batch.supplier}{batch.received > 1 && ` · ${count(batch.units)} of ${count(batch.received)} ${flow.unit}`}</p>
      : batch.status === "incoming" && batch.expectedUnits && batch.expectedUnits > batch.units
      ? <p>{count(batch.expectedUnits - batch.units)} of {count(batch.expectedUnits)} {flow.unit} received · <strong>{count(batch.units)} still due</strong></p>
      : batch.status === "incoming" ? <p>{count(batch.units)} {flow.unit} expected at {stage.name}</p>
      : batch.delivery?.direction === "outbound" ? <p>{count(batch.units)} {flow.unit} · {flow.output}</p>
      : batch.expectedUnits && batch.expectedUnits > batch.received
        ? <p>{count(batch.units)} {flow.unit} from the final receipt</p>
        : <p>{count(batch.units)} of {count(batch.received)} {flow.unit} from {batch.supplier}</p>}
    {batch.scrap > 0 && <small className={s.muted}>{count(batch.scrap)} {service ? "not completed" : "recorded as lost"}</small>}
    {service && batch.serviceResult && <div className={s.block} data-service-result>
      <h3>Completed internally</h3>
      <time dateTime={batch.serviceResult.completedAt}>{when.format(new Date(batch.serviceResult.completedAt))}</time>
      {batch.serviceResult.correction && <>
        <strong>Last change requested</strong>
        <p dir="auto">{batch.serviceResult.correction.requested}</p>
        <strong>Next handoff</strong>
        <p dir="auto">{batch.serviceResult.correction.handoff ?? "No handoff note was recorded."}</p>
      </>}
      <small>This records the team’s work. It doesn’t confirm client acceptance.</small>
      <BatchFocusLink {...props} />
    </div>}
    {service && !closed && <>
      {batch.requestedChange && <div className={s.block}>
        <h3>Check the requested change</h3>
        <p dir="auto">{batch.requestedChange}</p>
      </div>}
      {(batch.serviceUpdate || batch.requestedChange) && <div className={s.block} data-service-update={batch.serviceUpdate?.kind ?? "handoff"}>
        <h3>{batch.serviceUpdate?.kind === "returned" ? "Changes requested" : "Handoff note"}</h3>
        <p dir="auto">{batch.serviceUpdate?.note ?? "No handoff note was recorded."}</p>
      </div>}
      {!batch.question && <BatchFocusLink {...props} />}
    </>}
    {untracked ? <UntrackedShipment {...props} /> : batch.delivery && <Shipment {...props} />}
    <ReceiptLinks {...props} />
    {batch.question && <div id="world-hold" tabIndex={-1} className={s.warning}>
        <h3>{batch.proposedUnits === null ? "On hold" : service ? "Below minimum" : "Yield check"}</h3>
      <p>{batch.question}</p>
      <BatchFocusLink {...props} />
    </div>}
    {batch.canAct && !transit && !closed && (batch.status === "held" ? <Resolve {...props} /> : <Advance {...props} />)}
    {!closed && <div className={s.divider}>
      <Responsibility {...props} stage={stage} />
    </div>}
  </>;
}

function RecentActivity({ batch, open, base, flowPage = 1 }: BatchProps & { open?: boolean }) {
  return <details className={s.divider} open={open}>
    <summary>Recent activity</summary>
    <div className={s.stack}>
      {batch.events.slice().reverse().map(event => <div key={event.version}>
        <small className={s.muted}><time dateTime={event.at}>{when.format(new Date(event.at))}</time></small>
        <p>{event.summary}</p>
        {event.receiptBatchId && base &&
          <a href={`${base}/world?batchId=${encodeURIComponent(event.receiptBatchId)}&flowPage=${flowPage}`}>View this receipt</a>}
      </div>)}
    </div>
  </details>;
}

function BatchList({ data, flow, go, focus }: RouteProps) {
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
    const label = b.status === "active" ? flow.stages[b.stage].name : outboundSummary(b) ?? statusLabel(flow, b);
    if (service) return { kind: "batch", id: b.id, name: b.label, detail: `${b.supplier} · ${label}`, question: !!b.question };
    return { kind: "batch", id: b.id, name: b.label, detail: `${count(b.units)} ${flow.unit} · ${label}`, question: !!b.question };
  }
  return <div className={s.stack}>
    {trips.length > 0 && <>
      <h3>On the way</h3>
      <Rows entries={trips.map(b => {
        const route = b.status === "incoming" ? `From ${b.supplier}` : `To ${b.delivery.destination}`;
        return { kind: "delivery", id: b.id, name: b.label,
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
      <BatchDetails key={`${batch.id}-${batch.version}`} {...details} />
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
