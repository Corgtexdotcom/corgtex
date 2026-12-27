import { indexRoster, taggedMemberName } from "@corgtex/domain";

type Member = Parameters<typeof indexRoster>[0][number];

// Use the whole eligible roster, even when the current page has just one Action.
export function actionMembers(members: readonly Member[]) {
  const roster = indexRoster(members);
  return {
    options: Array.from(roster.values(), ({ id, name }) => ({ id, label: name })),
    labelFor(member: Member | null | undefined) {
      // Never reconstruct a redacted join. Archived Actions and former members
      // can still have a readable assignee without a current directory entry.
      if (!member) return null;
      return roster.get(member.id)?.name ?? taggedMemberName(member.id, member.user.displayName);
    },
  };
}
