import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

export type RosterMember = { id: string; practiceEpoch: number; name: string };

// A compact member index lets all current cases use the same eligibility check.
// Never use an email address as a substitute for a missing or ambiguous name.
export async function memberRoster(tx: Prisma.TransactionClient, filter: Prisma.MemberWhereInput) {
  const index = new Map<string, RosterMember>();
  const counts = new Map<string, number>();
  let last = "";
  for (;;) {
    const people = await tx.member.findMany({
      where: { ...filter, id: { gt: last } },
      select: { id: true, practiceEpoch: true, user: { select: { displayName: true } } },
      orderBy: { id: "asc" }, take: 500,
    });
    for (const { id, practiceEpoch, user } of people) {
      const label = user.displayName?.trim() ?? "";
      const name = label.includes("@") ? "" : label;
      const key = name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      index.set(id, { id, practiceEpoch, name });
      last = id;
    }
    if (people.length < 500) break;
  }
  for (const member of index.values()) {
    if (!member.name || (counts.get(member.name.toLowerCase()) ?? 0) > 1) {
      // A stable tag cannot be reassigned when another member leaves the roster.
      const suffix = createHash("sha256").update(member.id).digest("hex").slice(0, 10);
      member.name = (member.name ? member.name + " " : "") + "#" + suffix;
    }
  }
  return index;
}
