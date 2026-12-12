import { randomUUID } from "node:crypto";
import { prisma, type HumanActor } from "@corgtex/shared";
import { recordArtifactInputLineage } from "../source-lineage";

// Fictional profiles from the commitment simulation. Each circle has one shared role.
const profiles = [
  {
    profile: "startup", name: "Sprout Booking", size: 5,
    practice: "Anyone can run a reversible experiment after consulting affected teammates, within a €300 one-time budget.",
    teams: ["Bookings", "Customer support"],
  },
  {
    profile: "consultancy", name: "Fieldnote Studio", size: 20,
    practice: "Project teams negotiate delivery promises directly and both sides must accept any change.",
    teams: ["Proposal writing", "Peer review", "Research", "Delivery"],
  },
  {
    profile: "factory", name: "Oakline Furniture", size: 100,
    practice: "Production teams request extra help and qualified colleagues volunteer for a specific shift.",
    teams: ["Dispatch", "Packing", "Machining", "Assembly", "Finishing"],
  },
  {
    profile: "cooperative", name: "Harvest Basket Co-op", size: 500,
    practice: "Members have one vote each on permanent service changes and local teams can run time-limited trials by consent.",
    teams: ["Pickup", "Member access", "Growers", "Orders", "Sorting", "Cold storage", "Routes", "Market", "Food safety", "Accounts"],
  },
  {
    profile: "community", name: "Brookside Repair Club", size: 40,
    practice: "Qualified volunteers can claim or release a session without committee approval.",
    teams: ["Repair table", "Volunteer support", "Parts", "Events"],
  },
  {
    profile: "federation", name: "Open Trails Network", size: 120,
    practice: "Chapters manage local routes and their delegates decide shared standards after consulting every affected chapter.",
    teams: ["Pine chapter", "River chapter", "Summit chapter", "Lake chapter", "Coast chapter", "Meadow chapter"],
  },
] as const;

type Profile = typeof profiles[number];
type Participant = { actor: HumanActor; memberId: string };
type Organization = {
  workspaceId: string;
  profile: Profile["profile"];
  size: number;
  teamCount: number;
  owner: Participant;
  partner: Participant;
  observer: Participant;
  admin: Participant;
  people: Participant[];
};

const given = "Ari Bee Cleo Dara Eli Finn Gia Hugo Indigo Juno Kai Liv Mika Noa Oren Paz Quinn Ria Sam Teo Una Vivi Wren Xavi Yara".split(" ");
const family = "Alder Birch Cove Dune Elm Fox Glen Heath Isle Jade Kestrel Lake Moss North Oak Park Quill Reed Sage Thorn Vale West York Zephyr Ash Brook Clay Dawn Fern Grove Hill Lark".split(" ");

export function checkCommitmentFixtureTarget() {
  const value = process.env.DATABASE_URL;
  const error = new Error("Commitment fixtures require NODE_ENV=test and an explicit local corgtex_test database.");
  if (process.env.NODE_ENV !== "test" || !value || !URL.canParse(value)) throw error;
  const url = new URL(value);
  if (!["postgresql:", "postgres:"].includes(url.protocol)
    || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
    || url.pathname !== "/corgtex_test" || url.hash) throw error;
  // Reject connection-string overrides such as a second host or an alternate schema.
  for (const [key, parameter] of url.searchParams) {
    if (key === "schema" && parameter === "public") continue;
    if (["connection_limit", "pool_timeout"].includes(key) && /^\d+$/.test(parameter)) continue;
    throw error;
  }
}

/** Insert a new isolated cohort atomically. No logins, invitations, external jobs or cleanup. */
export async function seedCommitmentOrganizations(only?: Profile["profile"][]): Promise<Organization[]> {
  checkCommitmentFixtureTarget();
  return prisma.$transaction(async tx => {
    const [db] = await tx.$queryRaw<{ allowed: boolean }[]>`
      SELECT current_database() = 'corgtex_test' AND current_schema() = 'public' AS allowed`;
    if (!db?.allowed) throw new Error("Commitment fixtures refused a non-local or unexpected database.");

    const result: Organization[] = [];
    let person = 0;
    for (const { profile, name, size, teams, practice } of profiles) {
      if (only && !only.includes(profile)) continue;
      const workspaceId = randomUUID();
      const teamCount = teams.length;
      await tx.workspace.create({ data: {
        id: workspaceId, slug: `fixture-${profile}-${workspaceId}`, name, description: practice,
      } });

      const people = Array.from({ length: size }, (_, index): Participant => {
        const displayName = `${given[person % given.length]} ${family[Math.floor(person / given.length)]}`;
        person++;
        const user = { id: randomUUID(), displayName, email: `${profile}-${index}-${workspaceId}@example.test` };
        return { actor: { kind: "user", user }, memberId: randomUUID() };
      });
      await tx.user.createMany({ data: people.map(({ actor }) => ({
        ...actor.user, passwordHash: "disabled$commitment-fixture",
      })) });
      await tx.member.createMany({ data: people.map(({ actor, memberId }, index) => ({
        id: memberId, workspaceId, userId: actor.user.id, kind: "HUMAN" as const, isActive: true,
        role: index === size - 1 ? "ADMIN" as const : "CONTRIBUTOR" as const,
        joinedAt: new Date(Date.UTC(2026, 0, 1) + index * 1000),
      })) });

      const owner = people[0];
      const roleIds: string[] = [];
      for (const [sortOrder, team] of teams.entries()) {
        const circle = await tx.circle.create({ data: { workspaceId, name: team, sortOrder } });
        const role = await tx.role.create({ data: {
          circleId: circle.id, name: `${team} member`, accountabilities: [practice], artifacts: [],
        } });
        roleIds.push(role.id);
        // Directory and role readers require the original Circle and Role content receipts.
        for (const [kind, row] of [["Circle", circle], ["Role", role]] as const) {
          await recordArtifactInputLineage({
            tx, actor: owner.actor, workspaceId, artifact: { kind, id: row.id },
            content: row, origin: "HUMAN_ORIGINAL", inputs: [],
          });
        }
      }

      await tx.roleAssignment.createMany({ data: people.map(({ memberId }, index) => ({
        memberId, roleId: roleIds[index % teamCount],
      })) });
      // Round-robin assignment makes the next team-one member a nonparticipant.
      result.push({ workspaceId, profile, size, teamCount, owner, partner: people[1], observer: people[teamCount], admin: people[size - 1], people });
    }
    return result;
  }, { timeout: 60_000 });
}
