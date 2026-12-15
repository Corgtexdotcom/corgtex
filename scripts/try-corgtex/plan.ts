import type { Entry } from "./simulation";

const lobbyPlan = "Set up both repair benches in the lobby. Leave the ramp clear.";

export const replies = {
  details: {
    prompt: "Best room?",
    label: "Ask for details",
    suggestion: "Which room has step-free access and space for two benches?",
    example: "The lobby has a ramp and fits both benches. Room 2 is upstairs and the lift is out.",
    plan: lobbyPlan,
  },
  access: {
    prompt: "Step-free?",
    label: "Check access first",
    suggestion: "Which room has step-free access?",
    example: "The lobby has a ramp. I haven’t measured the floor space yet.",
    plan: null,
  },
  space: {
    prompt: "Will both fit?",
    label: "Check bench space",
    suggestion: "Will both benches fit in the lobby with the ramp clear?",
    example: "Both benches fit along the lobby’s east wall. The ramp stays clear.",
    plan: "Set both benches along the lobby’s east wall. Keep the ramp clear.",
  },
  layout: {
    prompt: "Where exactly?",
    label: "Check the layout",
    suggestion: "Where in the lobby should we put the benches to keep the ramp clear?",
    example: "Use the east wall. Both benches fit there and the ramp stays clear.",
    plan: "Set both benches along the lobby’s east wall. Keep the ramp clear.",
  },
  setup: {
    prompt: "What time?",
    label: "Check setup time",
    suggestion: "What time can we get into the lobby to set up on Saturday?",
    example: "I’ll unlock the lobby at 08:30 UTC. That gives us half an hour before opening.",
    plan: "Set up both benches along the lobby’s east wall at 08:30 UTC. Keep the ramp clear.",
  },
  call: {
    prompt: "Quick call?",
    label: "Suggest a call",
    suggestion: "Can we talk for ten minutes on Tuesday at 14:00 UTC about the room?",
    example: "I’m free Tuesday at 14:00 UTC. Send an invite if that works. The lobby has a ramp and fits both benches.",
    plan: lobbyPlan,
  },
  custom: {
    label: "Write my own",
    suggestion: "",
    example: "Let me check with the workshop. I know the lobby has a ramp and fits both benches.",
    plan: lobbyPlan,
  },
};
export type Reply = keyof typeof replies;

export type Plan = {
  done: boolean;
  update: string;
  lastReply?: { kind: Reply; message: string };
  entries: Entry[];
};

export function newPlan(): Plan {
  return {
    done: false, update: "",
    entries: [{ by: "Ari", title: "Assigned to Bee", detail: "Choose a room with step-free access for Saturday’s repair desk." }],
  };
}

// Replies are illustrations selected by the user, never generated from or
// triggered by interpreting their text. Only explicit updates enter the handoff.
export function exchange(plan: Plan, kind: Reply, message: string): Plan {
  return { ...plan, lastReply: { kind, message: message.trim() }, entries: [...plan.entries,
    { by: "Bee", title: replies[kind].label, detail: message.trim() },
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
    { by: "Bee", title: plan.done ? "Reopened" : "Marked done", detail: "Repair plan" },
  ] };
}
