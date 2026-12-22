import type { PracticeCommand, PracticeStep } from "@corgtex/domain";

const rejected = ["INVALID_INPUT", "INVALID_STATE", "OUT_OF_SCOPE", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT"] as const;
type Failure = typeof rejected[number] | "FORBIDDEN" | "UNKNOWN";
export type Attempt = { kind: PracticeStep["kind"]; error?: Failure };

export function canSubmit(attempt: Attempt | undefined, kind: Attempt["kind"]) {
  if (!attempt || attempt.error === "INVALID_INPUT" || attempt.error === "OUT_OF_SCOPE") return true;
  // Until the server confirms the outcome, even a different button on this record must wait.
  return attempt.error === "UNKNOWN" && attempt.kind === kind;
}

export async function sendPractice(workspaceId: string, command: PracticeCommand): Promise<Failure | "SAVED" | "DENIED"> {
  try {
    const result = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/practices`, {
      method: "POST", headers: { "Content-Type": "application/json" }, redirect: "manual",
      body: JSON.stringify(command), signal: AbortSignal.timeout(60_000),
    });
    if (result.type === "opaqueredirect" || result.status === 401 || result.status === 404) return "DENIED";
    if (result.status === 403) {
      // A named participant may have lost eligibility while the viewer still has access.
      const body = await result.json().catch(() => null);
      return body?.error?.code === "FORBIDDEN" ? "FORBIDDEN" : "DENIED";
    }
    const data = await result.json();
    if (result.ok) {
      return data?.caseId === command.caseId && data.version === command.expectedVersion + 1 ? "SAVED" : "UNKNOWN";
    }
    if (result.status < 500) return rejected.find(code => code === data?.error?.code) ?? "UNKNOWN";
  } catch {
    // The request may have committed before the connection was lost.
  }
  return "UNKNOWN";
}
