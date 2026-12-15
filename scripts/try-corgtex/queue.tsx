import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { focusDecision } from "./card";

export const cases = [
  { title: "Repair plan", id: "PLAN", slug: "repair-plan" },
  { title: "Friday review", id: "PEER", slug: "friday-review" },
  { title: "Repair desk", id: "SHIFT", slug: "repair-desk" },
  { title: "Team calendar", id: "ADVICE", slug: "team-calendar" },
  { title: "Collection hours", id: "CONSENT", slug: "collection-hours" },
  { title: "Tool library", id: "BALLOT", slug: "tool-library" },
] as const;

const labels = {
  normal: "Ready", priority: "Priority", skipped: "Skipped", reminder: "Reminder", backlog: "Backlog",
};
type Position = keyof typeof labels;
type Queue = { positions: Position[]; day: number };
type Undo = { before: Queue; from: number; wasPaused: boolean; message: string };
const fresh = (): Queue => ({ positions: cases.map(() => "normal"), day: 1 });
const ready = (position: Position) => position === "normal" || position === "priority";

export function useQueue(index: number, guides: { done: boolean }[], select: (i: number) => void) {
  const [queue, setQueue] = useState(fresh);
  const [undo, setUndo] = useState<Undo>();
  const [paused, setPaused] = useState(false);
  const { positions, day } = queue;
  const later = positions.flatMap((p, i) => ready(p) ? [] : [i]);
  const reminders = later.filter(i => positions[i] === "reminder");

  // Keep a stable circular order inside each priority group. Bounded lookup
  // also covers the last open card being set aside.
  const remaining = cases.map((_, i) => (index + i + 1) % cases.length)
    .filter(i => i !== index && !guides[i].done);
  const next = remaining.find(i => positions[i] === "priority") ?? remaining.find(i => ready(positions[i]))
    ?? remaining.find(i => positions[i] === "skipped");

  function review() {
    setPaused(true);
    focusDecision();
  }
  function move(i: number, position: Position) {
    const message = position === "reminder" ? "Reminder set for demo day " + (day + 2) : labels[position];
    setUndo({ before: queue, from: index, wasPaused: paused, message: cases[i].title + " · " + message });
    setQueue({ day, positions: positions.map((p, j) => i === j ? position : p) });
    if (ready(position)) select(i);
    else if (next !== undefined) select(next);
    else review();
  }
  // Only this explicit simulation advances the queue clock. All pending
  // reminders were set for the same two-day interval. Case clocks stay put.
  function advance() {
    const dayAfter = day + 2;
    setUndo({ before: queue, from: index, wasPaused: paused, message: "Demo day " + dayAfter + " · Reminders are ready" });
    setQueue({ day: dayAfter, positions: positions.map(p => p === "reminder" ? "normal" : p) });
    select(reminders[0]);
  }
  function restore() {
    if (!undo) return;
    setQueue(undo.before);
    setUndo(undefined);
    if (undo.wasPaused) review();
    else select(undo.from);
  }
  // A completed or reset card cannot still have a personal reminder. Opening
  // a link alone never changes priority or brings a deferred case back.
  function clear(scope: "all" | "current" | "in-progress") {
    setUndo(undefined);
    if (scope === "in-progress" && positions[index] === "priority") return;
    setQueue(scope === "all" ? fresh() : { day, positions: positions.map((p, i) => i === index ? "normal" : p) });
  }
  return { next, position: positions[index], positions, day, later, reminders, undo, paused, setPaused,
    review, move, advance, restore, clear };
}

type Props = { queue: ReturnType<typeof useQueue> };

export function Notice({ queue }: Props) {
  return queue.undo && <div className="notice" role="status">
    {queue.undo.message} <button data-undo onClick={queue.restore}>Undo</button>
  </div>;
}

export function Later({ queue, index, done }: Props & { index: number; done: boolean }) {
  const { position, positions, day, later, reminders, paused, move } = queue;
  if (done && !later.length) return null;
  return <details data-later key={position} className="later" open={paused || undefined}>
    <summary>
      {position !== "normal" && !paused ? labels[position] + " · " : ""}Later{later.length ? " (" + later.length + ")" : ""}
      <ChevronDown aria-hidden size={16}/>
    </summary>
    {!paused && !done && <>
      <p>Only your queue changes. Skipped cards come back after ready work. Backlog cards wait here.</p>
      <div className="tools">
        <button onClick={() => move(index, "skipped")}>Skip for now</button>
        <button onClick={() => move(index, "reminder")}>Remind me in 2 days</button>
        <button onClick={() => move(index, "backlog")}>Move to backlog</button>
        <button onClick={() => move(index, position === "priority" ? "normal" : "priority")}>
          {position === "priority" ? "Remove priority" : "Prioritize"}
        </button>
      </div>
    </>}
    {later.length > 0 && <ul>
      {later.map(i => <li key={i}>
        <button onClick={() => move(i, "normal")}>Bring back · {cases[i].title}</button>
        <span>{positions[i] === "reminder" ? "Day " + (day + 2) : labels[positions[i]]}</span>
      </li>)}
    </ul>}
    {reminders.length > 0 && <>
      <p>Demo day {day}. Advance the clock to see your reminders here. No notifications are sent.</p>
      <button onClick={queue.advance}>Advance 2 days</button>
    </>}
  </details>;
}
