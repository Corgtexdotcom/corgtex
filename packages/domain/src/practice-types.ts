// Shared wire types. All times are ISO 8601 UTC, all costs are whole euro cents.
export type PracticeMethod = "SHIFT" | "ADVICE" | "CONSENT" | "BALLOT";
export type PracticeRule = "ALL_RESPOND" | "MAJORITY" | "NO_BLOCK";
export type PracticeChoice = "YES" | "NO" | "ABSTAIN" | "BLOCK";
export type PracticeSetup = {
  method: PracticeMethod;
  title: string;
  terms: string;
  source: string;
  fallback: string;
  leadId: string;
  eligibleIds: string[];
  endsAt: string;
  ceilingCents?: number;
  rule?: PracticeRule;
};
export type PracticeStep =
  | ({ kind: "OPEN" } & PracticeSetup)
  | { kind: "CLAIM" | "PASS" | "RELEASE" }
  | { kind: "QUOTE"; amountCents: number; recurring: boolean; evidence: string }
  | { kind: "ADVISE"; evidence: string }
  | { kind: "RESPOND"; choice: PracticeChoice; evidence: string }
  | { kind: "REVISE"; terms: string; evidence: string }
  | { kind: "DECIDE" | "STOP"; evidence: string };
export type PracticeCommand = { requestId: string; caseId: string; expectedVersion: number; step: PracticeStep };
export type PracticeContext = { memberId: string; isAdmin: boolean; activeIds: string[]; now: string };
export type PracticePhase = "OPEN" | "ACTIVE" | "DECLINED" | "STOPPED" | "EXPIRED" | "REVIEW";
export type PracticeState = PracticeSetup & {
  issuerId: string;
  openedAt: string;
  revision: number;
  phase: PracticePhase;
  ownerId?: string;
  amountCents?: number;
  decisions: Record<string, PracticeChoice>;
  advice: Record<string, string>;
  passed: string[];
  reason?: string;
};
export type PracticeEvent = { version: number; actorId: string; at: string; step: PracticeStep | { kind: "EXPIRE" } };
export type PracticeRecord = {
  caseId: string; version: number; state: PracticeState; events: PracticeEvent[]; activeIds: string[];
  work?: { canCreate: boolean; tasks: { id: string; title: string; completed: boolean }[] };
};
export type PracticeBoard = {
  memberId: string;
  isAdmin: boolean;
  now: string;
  members: { id: string; name: string }[];
  items: PracticeRecord[];
  hasMore: boolean;
  page: number;
  through?: string;
};
export type RuleOutcome = "MET" | "UNMET" | "REVIEW";
