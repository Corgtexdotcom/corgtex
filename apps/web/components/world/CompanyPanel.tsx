import { ArrowRight } from "lucide-react";
import { lotReference } from "./lot-reference";
import { loadDetails, outboundSummary, untrackedStatus } from "./company";
import { type Entry, type PanelProps, type WorldIndex } from "./model";
import { Line, Rows } from "./View";
import s from "./world.module.css";

type Props = Pick<PanelProps, "focus" | "data" | "go"> & { index: WorldIndex };

export function InTransit({ index, go }: Pick<Props, "index" | "go">) {
  const { deliveries } = index.company;
  if (!deliveries.length) return null;
  return <div className={s.divider}>
    <div className={s.row}>
      <h3 className={s.grow}>On the way · {deliveries.length}</h3>
      <button className={s.link} onClick={() => go("network")}>All routes <ArrowRight size={14} /></button>
    </div>
    <Rows entries={deliveries.slice(0, 2)} go={go} />
  </div>;
}

export function CompanyPanel({ focus, index, go, data }: Props) {
  const { company } = index;
  if (focus.kind === "district") {
    const district = company.districts.get(focus.id);
    return district ? <>
      <small className={s.eyebrow}>District</small><h2>{district.name}</h2>
      <Rows go={go} entries={district.members} />
    </> : <p>District unavailable.</p>;
  }
  if (focus.kind === "network") {
    const flow = index.places.find(e => e.kind === "flow" && e.id === focus.id);
    const journeys = company.journeys.filter(j => !focus.id || j.batch.flowId === focus.id);
    return <>
      <small className={s.eyebrow}>{flow?.name ?? "Company map"}</small>
      <h2>On the way · {journeys.length}</h2>
      <small>Truck positions are estimates based on departure and ETA. Select a delivery to trace its route.</small>
      <Rows entries={journeys.map(j => j.entry)} go={go} empty={<p>No deliveries in transit.</p>} />
      {journeys.length > 5 && <small>The map shows up to five trucks at a time, including the selected delivery.</small>}
      {data.hasMoreDeliveries && <small>See other batch pages for more deliveries.</small>}
      {flow && <Line entry={flow} go={go} />}
      <div className={s.divider}>
        <h3>Suppliers &amp; destinations</h3>
        <Rows entries={company.endpoints.filter(p => !focus.id || p.loads.some(b => b.flowId === focus.id))}
          go={go} empty={<small>No connected sites on this page.</small>} />
      </div>
    </>;
  }
  const endpoint = company.partners.get(focus.kind + "/" + focus.id);
  if (!endpoint) return <p>This site isn’t on the current batch page.</p>;
  const flowIds = new Set(endpoint.loads.map(b => b.flowId));
  const trips = company.journeys.filter(j => j.from === endpoint || j.to === endpoint);
  const moving = new Set(trips.map(j => j.batch.id));
  const history: Entry[] = endpoint.loads.filter(b => !moving.has(b.id)).map(b => ({
    kind: "batch", id: b.id, name: b.label, lotRef: lotReference(b.id), question: !!b.question,
    detail: endpoint.kind === "customer" ? "Delivered · " + loadDetails(b, data.flows.find(f => f.id === b.flowId)!.unit)
      : outboundSummary(b) ?? (b.status === "incoming" ? "Inbound" : b.status === "active" ? "In production" :
      b.status === "held" ? "On hold" : b.status === "rejected" ? "Rejected" : untrackedStatus),
  }));
  return <>
    <small className={s.eyebrow}>{endpoint.detail}</small>
    <h2>{endpoint.name}</h2>
    {trips.length > 0 && <><h3>On the way</h3><Rows entries={trips.map(j => j.entry)} go={go} /></>}
    <div className={s.divider}><h3>Connected production</h3>
      <Rows entries={index.places.filter(e => e.kind === "flow" && flowIds.has(e.id))} go={go} />
    </div>
    {history.length > 0 && <div className={s.divider}><h3>Other batches</h3><Rows entries={history} go={go} /></div>}
    {data.hasMoreBatches && <small>Showing records on this page and open deliveries.</small>}
  </>;
}
