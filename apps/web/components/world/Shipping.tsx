"use client";

import { useLocale, useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Factory, MapPinned, Truck } from "lucide-react";
import { LotReference } from "./LotReference";
import { deliveryProgress } from "./company";
import { arrivalChoices, arrivalOffset, localMinute, sameMinute } from "./arrival";
import type { Data, PanelProps } from "./model";
import s from "./world.module.css";
import css from "./shipping.module.css";

type Batch = Data["batches"][number];
type Flow = Data["flows"][number];

type MovingBatch = Batch & { delivery: NonNullable<Batch["delivery"]> & { arrivedAt?: undefined } };
export function inTransit(batch: Batch): batch is MovingBatch {
  return !!batch.delivery && !batch.delivery.arrivedAt;
}

export const formatUnits = new Intl.NumberFormat("en-US").format;
const dateOptions: Intl.DateTimeFormatOptions = {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
};
const dateTime = new Intl.DateTimeFormat("en", dateOptions);
const currentYear = new Date().getFullYear();

function Time({ value }: { value: string }) {
  const date = new Date(value);
  const formatter = new Intl.DateTimeFormat(useLocale(), date.getFullYear() === currentYear
    ? dateOptions : { ...dateOptions, year: "numeric" });
  return <time dateTime={value}>{formatter.format(date)}</time>;
}

const utc = new Intl.DateTimeFormat("en-GB", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
});

export function DeliveryFields({ currentEta }: { currentEta?: string }) {
  const t = useTranslations("world");
  const input = useRef<HTMLInputElement>(null);
  const initial = currentEta ? localMinute(new Date(currentEta)) : "";
  const [value, setValue] = useState(initial);
  const choices = arrivalChoices(value);
  return <>
    <label>{t("eta")}
      <input type="datetime-local" name="eta" required max="9999-12-31T23:59" aria-label={t("eta")}
        ref={input} defaultValue={initial}
        onInput={e => {
          e.currentTarget.setCustomValidity("");
          setValue(e.currentTarget.value);
        }} />
      <small>{t("localTime")} · {dateTime.resolvedOptions().timeZone.replaceAll("_", " ")}</small>
    </label>
    {choices.length > 1 && <fieldset key={value} className={css.occurrences}>
      <legend>{t("ambiguous")}</legend>
      {choices.map((date, i) => <label key={date.toISOString()}>
        <input type="radio" name="arrivalOffset" value={date.toISOString()} required
          defaultChecked={sameMinute(date, currentEta)}
          onChange={() => input.current?.setCustomValidity("")} />
        <span>{i === 0 ? t("earlier") : t("later")} · {arrivalOffset(date)}
          <small>{utc.format(date)} UTC</small>
        </span>
      </label>)}
    </fieldset>}
    {!currentEta && <label>{t("carrier")}<input name="carrier" maxLength={120} placeholder={t("company")} /></label>}
  </>;
}

type ArrivalCopy = (key: "firstOrSecond" | "future" | "newTime") => string;
export function readArrival(form: HTMLFormElement, t: ArrivalCopy, currentEta?: string) {
  const input = form.elements.namedItem("eta");
  if (!(input instanceof HTMLInputElement)) return null;
  const data = new FormData(form);
  const choices = arrivalChoices(input.value);
  const at = choices.length > 1 ? choices.find(date => date.toISOString() === data.get("arrivalOffset")) : choices[0];
  if (!at && choices.length > 1) {
    input.setCustomValidity(t("firstOrSecond"));
  } else if (!at || at.getTime() <= Date.now()) {
    input.setCustomValidity(t("future"));
  } else if (sameMinute(at, currentEta)) {
    input.setCustomValidity(t("newTime"));
  }
  if (!at || !input.validity.valid) {
    input.reportValidity();
    return null;
  }
  const carrier = String(data.get("carrier") ?? "").trim();
  return { eta: at.toISOString(), ...(carrier && { carrier }) };
}

export function TrackingOption({ batchId, paused = false }: { batchId: string; paused?: boolean }) {
  const t = useTranslations("world");
  const [tracking, setTracking] = useState(false);
  // Keep the draft while the operator edits quantity through a low yield.
  // Disabled fields never validate or submit as part of a hold.
  return <fieldset className={css.tracking} hidden={paused} disabled={paused} aria-label={t("shipment")}>
    <LotReference batchId={batchId} packingSlip />
    <button type="button" className={s.link} aria-expanded={tracking} onClick={() => setTracking(!tracking)}>
      <Truck size={16} /> {t("track")} <ChevronDown size={15} className={tracking ? css.open : undefined} />
    </button>
    {tracking && <>
      <label>{t("destination")}<input name="destination" required maxLength={120} placeholder={t("customer")} /></label>
      <DeliveryFields />
    </>}
    {!tracking && <small>{t("noTracking")}</small>}
  </fieldset>;
}

export function readDispatch(form: HTMLFormElement, t: ArrivalCopy) {
  const destination = new FormData(form).get("destination");
  if (destination === null) return {};
  const timing = readArrival(form, t);
  return timing && { delivery: { destination, ...timing } };
}

type TripProps = PanelProps & { batch: Batch; flow: Flow };

function PartialReceipt({ batch, flow, busy, send, cancel }: TripProps & { cancel: () => void }) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const [value, setValue] = useState("");
  const units = Number(value);
  const valid = Number.isInteger(units) && units > 0 && units < batch.units;
  const balance = batch.units - units;
  return <form onSubmit={event => {
    event.preventDefault();
    if (!valid || busy) return;
    void send({ kind: "arrive", batchId: batch.id, version: batch.version, units },
      t("partSuccess", { units: count(units), balance: count(balance) }));
  }}>
    <label>{t("qty")}
      <input autoFocus type="number" inputMode="numeric" required min={1} max={batch.units - 1} step={1}
        value={value} onChange={event => setValue(event.target.value)} aria-describedby="receipt-balance" />
    </label>
    <p className={s.block} id="receipt-balance" aria-live="polite">
      {valid ? t("partPreview", {
        units: count(units), unit: flow.unit, stage: flow.stages[0].name, balance: count(balance), supplier: batch.supplier,
      }) : t("partHelp", { max: count(batch.units - 1) })}
    </p>
    <div className={s.row}>
      <button className={s.primary} disabled={busy || !valid}>{t("savePart")}</button>
      <button type="button" className={s.link} disabled={busy} onClick={cancel}>{t("cancel")}</button>
    </div>
  </form>;
}

export function BatchFocusLink({ batch, base, flowPage = 1, focusEnabled }: TripProps) {
  const t = useTranslations("world");
  if ((!batch.canAct && !batch.canReviewDelivery && !batch.untrackedDispatchAt && !batch.serviceResult) || !base || !focusEnabled) return null;
  return <a href={`${base}/today?focus=1&batchId=${encodeURIComponent(batch.id)}&flowPage=${flowPage}`}>{t("focus")}</a>;
}

export function Shipment(props: TripProps) {
  const t = useTranslations("world");
  const count = useFormatter().number;
  const { batch, flow, go, focus, busy, send } = props;
  const [editing, setEditing] = useState<"eta" | "partial">();
  const [now, setNow] = useState<number>();
  const trip = batch.delivery;
  const active = inTransit(batch);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [active]);
  if (!trip) return null;
  const inbound = trip.direction === "inbound";
  if (inbound && !active && focus.kind !== "delivery") return null;
  const late = active && now !== undefined && now >= Date.parse(trip.eta);
  const ref = { batchId: batch.id, version: batch.version };

  return <>
    <div className={s.block} id="world-shipment" tabIndex={-1}>
      <div className={css.route}>
        {inbound ? <button type="button" className={css.endpoint} aria-label={t("supplierLink", { supplier: batch.supplier })}
          onClick={() => go("supplier", batch.supplier.trim().toLowerCase())}>{batch.supplier}</button>
          : <span>{flow.title}</span>}
        <ArrowRight size={16} aria-label={t("to")} />
        {inbound ? <span>{flow.title}</span>
          : <button type="button" className={css.endpoint} aria-label={t("customerLink", { customer: trip.destination })}
            onClick={() => go("customer", trip.destination.trim().toLowerCase())}>{trip.destination}</button>}
      </div>
      {active && <progress className={css.progress} max={1} value={now && deliveryProgress(batch, now)}
        aria-label={t("progress")} />}
      <small>{t("dispatched")} · <Time value={trip.departedAt} /></small>
      {!inbound && batch.dispatchEta && batch.dispatchEta !== trip.eta &&
        <small>{t("dispatchEta")} · <Time value={batch.dispatchEta} /></small>}
      {!inbound && trip.arrivedAt && <small>{t("lastEta")} · <Time value={trip.eta} /></small>}
      {trip.arrivedAt ? <strong>{inbound ? t("receivedStatus") : t("confirmed")} · <Time value={trip.arrivedAt} /></strong>
        : <strong className={late ? css.late : undefined}>
          {late ? t("late") : t("expected")} · <Time value={trip.eta} />
        </strong>}
      {trip.carrier && <small><Truck size={15} /> {trip.carrier}</small>}
      {active && <small>{t("verifyArrival")}</small>}
      {active && !inbound && batch.canAct && <small>{t("fullOnly")} · {count(batch.units)} {flow.unit}</small>}
    </div>
    {batch.canAct && active && (editing === "partial" ? <PartialReceipt {...props} cancel={() => setEditing(undefined)} />
      : editing === "eta" ?
      <form onSubmit={event => {
        event.preventDefault();
        const timing = readArrival(event.currentTarget, t, trip.eta);
        if (timing) void send({ kind: "reschedule", ...ref, eta: timing.eta }, t("etaSaved"));
      }}>
        <DeliveryFields currentEta={trip.eta} />
        <div className={s.row}>
          <button className={s.primary} disabled={busy}>{t("saveEta")}</button>
          <button type="button" className={s.link} onClick={() => setEditing(undefined)}>{t("cancel")}</button>
        </div>
      </form> :
      <div className={s.row}>
        <button type="button" className={s.primary} disabled={busy}
          onClick={() => send({ kind: "arrive", ...ref }, inbound ? t("receivedLot") : t("confirmed"))}>
          {inbound ? t("checkIn") : t("checkOut")}
        </button>
        {inbound && batch.units > 1 && <button type="button" disabled={busy}
          onClick={() => setEditing("partial")}>{t("receivePart")}</button>}
        <button type="button" className={s.link} disabled={busy} onClick={() => setEditing("eta")}>{t("editEta")}</button>
      </div>
    )}
    {(active || batch.canReviewDelivery) && <BatchFocusLink {...props} />}
    {focus.kind === "delivery" ?
      <button type="button" className={inbound && !active ? s.primary : s.link} onClick={() => go("batch", batch.id)}>
        <Factory size={16} /> {t("openFactory")}
      </button> :
      active && <button className={s.link} onClick={() => go("delivery", batch.id)}><MapPinned size={16} /> {t("onMap")}</button>}
  </>;
}
