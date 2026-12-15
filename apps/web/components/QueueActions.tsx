import { AlarmClock, AlarmClockOff, Archive, ArchiveRestore, SkipForward, Star, type LucideIcon } from "lucide-react";

type Placement = "NORMAL" | "PRIORITY" | "REMIND" | "BACKLOG";
type Move = "skip" | Placement;
type Labels = Record<"queue" | "skip" | "remind" | "backlog" | "priority" | "remove" | "restore", string>;

export function QueueActions({ labels, placement, canOrganize, active, onMove }: {
  labels: Labels;
  placement: Placement;
  canOrganize: boolean;
  active: boolean;
  onMove: (move: Move) => void;
}) {
  const priority = placement === "PRIORITY";
  const reminder = placement === "REMIND" && !active;
  const backlog = placement === "BACKLOG";

  function action(move: Move, label: string, Icon: LucideIcon, pressed?: boolean) {
    return <button type="button" data-move={move} title={label} aria-label={label}
      aria-pressed={pressed} onClick={event => {
        // A second tap must not put the next card aside, too.
        if (event.detail <= 1) onMove(move);
      }}>
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" fill={pressed ? "currentColor" : "none"}/>
    </button>;
  }

  if (!active && !canOrganize) return null;
  return <div role="group" aria-label={labels.queue} className="cx-queue-actions" data-queue-actions>
    {active && action("skip", labels.skip, SkipForward)}
    {canOrganize && <>
      {reminder ? action("NORMAL", labels.restore, AlarmClockOff) : action("REMIND", labels.remind, AlarmClock)}
      {backlog ? action("NORMAL", labels.restore, ArchiveRestore) : action("BACKLOG", labels.backlog, Archive)}
      {action(priority ? "NORMAL" : "PRIORITY", priority ? labels.remove : labels.priority, Star, priority)}
    </>}
  </div>;
}
