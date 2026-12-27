import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

export type RosterMember = { id: string; practiceEpoch: number; name: string };
type Candidate = { id: string; practiceEpoch: number; user: { displayName: string | null } };

function safeName(displayName: string | null) {
  const name = displayName?.trim() ?? "";
  return name.includes("@") ? "" : name;
}

// A stable tag cannot be reassigned when another member leaves the roster.
export function taggedMemberName(id: string, displayName: string | null) {
  const name = safeName(displayName);
  const suffix = createHash("sha256").update(id).digest("hex").slice(0, 10);
  return name ? `${name} #${suffix}` : `#${suffix}`;
}

// Count names across the entire eligible directory, regardless of page or case.
// Never use an email address as a substitute for a missing or ambiguous name.
export function indexRoster(people: readonly Candidate[]) {
  const index = new Map<string, RosterMember>();
  const counts = new Map<string, number>();
  for (const { id, practiceEpoch, user } of people) {
    const name = safeName(user.displayName);
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
    index.set(id, { id, practiceEpoch, name });
  }
  for (const member of index.values()) {
    if (!member.name || (counts.get(member.name.toLowerCase()) ?? 0) > 1) {
      member.name = taggedMemberName(member.id, member.name);
    }
  }
  return index;
}

export async function memberRoster(tx: Prisma.TransactionClient, filter: Prisma.MemberWhereInput) {
  const people: Candidate[] = [];
  let last = "";
  for (;;) {
    const batch = await tx.member.findMany({
      where: { ...filter, id: { gt: last } },
      select: { id: true, practiceEpoch: true, user: { select: { displayName: true } } },
      orderBy: { id: "asc" }, take: 500,
    });
    people.push(...batch);
    if (batch.length < 500) return indexRoster(people);
    last = batch[batch.length - 1].id;
  }
}
