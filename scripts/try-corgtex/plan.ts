import type { Entry } from "./simulation";

const ready = "Northstar approved the CRM export. Ari verified the backup. The migration can proceed on Friday.";

export const replies = {
  details: {
    suggestion: "Is the CRM export approved and the backup verified?",
    example: "Northstar signed off this morning. I tested the backup and it restored successfully.",
    plan: ready,
  },
  call: {
    suggestion: "Can we review the backup at 14:00 UTC?",
    example: "14:00 works. I verified the backup but I’m waiting for Northstar’s approval.",
    plan: null,
  },
  approval: {
    suggestion: "Has Northstar approved the export yet?",
    example: "Yes, the client just signed off. Both checks are complete.",
    plan: ready,
  },
  owner: {
    suggestion: "Who will run the migration on Friday?",
    example: "I’ll lead the migration and send the results to Northstar.",
    plan: "Ari will run the CRM migration on Friday and send the results to Northstar.",
  },
  other: {
    suggestion: "",
    example: "I’m leading the migration. Northstar approved the export and I verified the backup.",
    plan: ready,
  },
};
export type Reply = keyof typeof replies;

export type Plan = {
  done: boolean;
  update: string;
  lastReply?: Reply;
  entries: Entry[];
};

export function newPlan(): Plan {
  return {
    done: false, update: "",
    entries: [{ by: "Ari", title: "Assigned to Bee", detail: "Confirm client approval and backup status before the CRM migration." }],
  };
}

// The demo shows a scripted answer for the chosen path. Written text stays in this tab.
export function exchange(plan: Plan, kind: Reply, message: string): Plan {
  return { ...plan, lastReply: kind, entries: [...plan.entries,
    { by: "Bee", title: "Asked Ari", detail: message.trim() },
    { by: "Ari", title: "Example reply", detail: replies[kind].example },
  ] };
}

export function savePlan(plan: Plan, message: string): Plan {
  return { ...plan, update: message.trim(), entries: [...plan.entries,
    { by: "Bee", title: "Updated the task", detail: message.trim() },
  ] };
}

export function toggleDone(plan: Plan): Plan {
  return { ...plan, done: !plan.done, entries: [...plan.entries,
    { by: "Bee", title: plan.done ? "Reopened" : "Marked done", detail: "Launch plan" },
  ] };
}
