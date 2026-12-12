import { randomUUID } from "node:crypto";
import type { HumanActor } from "@corgtex/shared";
import { createAction } from "../actions";
import { submitCommitment } from "../commitments";
import type { PracticeChoice, PracticeStep } from "../practice-types";
import { runWithPracticeClock, submitPractice } from "../practices";
import { seedCommitmentOrganizations } from "./commitment-fixtures";

const day = 86_400_000;
const iso = (time: number) => new Date(time).toISOString();

/** Fresh fictional studio. The shared fixture checks the local test database before any write. */
export async function seedPracticeDemo() {
  const [team] = await seedCommitmentOrganizations(["consultancy"]);
  const { workspaceId, admin, owner, partner, observer, people } = team;
  const today = new Date();
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const wednesday = midnight + ((3 - today.getUTCDay() + 6) % 7 + 1) * day;
  const friday = iso(wednesday + 2 * day).slice(0, 10);
  const leadId = owner.memberId;
  const delegates = [partner.memberId, observer.memberId];

  await createAction(owner.actor, {
    workspaceId, title: "Wednesday handoff", assigneeMemberId: leadId, isPrivate: false,
    bodyMd: `Wednesday ${iso(wednesday).slice(0, 10)}, 10:00–12:00 UTC. Hand the current draft to the review team.`,
  });
  const offer = await submitCommitment(owner.actor, {
    workspaceId, kind: "OFFER", requestId: randomUUID(), partnerMemberId: partner.memberId,
    title: "Review the library proposal",
    terms: `Friday ${friday}, 10:00–12:00 UTC. Keep the Wednesday 10:00–12:00 UTC handoff.`,
  });
  await submitCommitment(partner.actor, {
    workspaceId, kind: "COUNTER", requestId: randomUUID(), threadId: offer.threadId, expectedVersion: offer.version,
    terms: `Friday ${friday}, 12:00–14:00 UTC. Keep the Wednesday 10:00–12:00 UTC handoff.`,
  });

  // Use real transitions throughout. No direct edits to decisions, event times or workflow state.
  async function record(steps: [HumanActor, PracticeStep][], start?: number) {
    const caseId = randomUUID();
    let expectedVersion = 0;
    for (const [index, [actor, step]] of steps.entries()) {
      const send = () => submitPractice(actor, workspaceId, { requestId: randomUUID(), caseId, expectedVersion, step });
      const receipt = start === undefined ? await send() : await runWithPracticeClock(iso(start + index * 60_000), send);
      expectedVersion = receipt.version;
    }
    return caseId;
  }

  const trialEnd = midnight - day;
  const consent = await record([
    [admin.actor, {
      kind: "OPEN", method: "CONSENT", title: "Try a later collection time", leadId,
      source: "Delivery team agreement 4. Pickup and access delegates must both consent to a four-week trial.",
      terms: "Move collection from 17:00 to 18:00 UTC for four weeks.",
      fallback: "Return to the regular 17:00 UTC collection. Any extension needs fresh consent.",
      eligibleIds: delegates, endsAt: iso(trialEnd),
    }],
    [observer.actor, {
      kind: "RESPOND", choice: "BLOCK", evidence: "The last accessible bus leaves at 17:45 UTC. Some members cannot collect at 18:00.",
    }],
    [owner.actor, {
      kind: "REVISE", terms: "Open from 17:00–18:30 UTC for four weeks. Check staffing after two weeks.",
      evidence: "Keeping the early slot lets people catch the 17:45 bus.",
    }],
    [partner.actor, { kind: "RESPOND", choice: "YES", evidence: "The pickup team can cover both ends of the revised window." }],
    [observer.actor, { kind: "RESPOND", choice: "YES", evidence: "The 17:00 start restores access before the last bus." }],
    [owner.actor, { kind: "DECIDE", evidence: "Both delegates consented to the revised window for the trial only." }],
  ], trialEnd - 28 * day - 5 * 60_000);

  const voters = people.slice(1, 6);
  const responses: [PracticeChoice, string][] = [
    ["YES", "There is space in the east room."],
    ["YES", "A monthly borrowing day would help members."],
    ["YES", "We can reuse the existing catalogue."],
    ["BLOCK", "The proposed room has no step-free entrance."],
    ["ABSTAIN", "I have no preference between the locations."],
  ];
  const ballot = await record([
    [admin.actor, {
      kind: "OPEN", method: "BALLOT", title: "Open a shared tool library", leadId,
      source: "Council charter 2. Five elected seats decide the pilot location.",
      terms: "Use the east room for one borrowing day per month during the pilot.",
      fallback: "Keep the existing lending desk until the council agrees on a location.",
      eligibleIds: voters.map(person => person.memberId), endsAt: iso(midnight + 30 * day), rule: "NO_BLOCK",
    }],
    ...responses.map(([choice, evidence], index): [HumanActor, PracticeStep] => [
      voters[index].actor, { kind: "RESPOND", choice, evidence },
    ]),
  ]);

  const advice = await record([[admin.actor, {
    kind: "OPEN", method: "ADVICE", title: "Choose a scheduling tool", leadId,
    source: "Studio budget agreement 7. The lead must consult the review team before deciding.",
    terms: "Try a scheduling tool for one month. One payment of up to €300. No subscription or automatic renewal.",
    fallback: "Keep the team calendar. A purchase outside this mandate needs a new decision.",
    eligibleIds: [partner.memberId], endsAt: iso(midnight + 30 * day), ceilingCents: 30_000,
  }]]);

  const saturday = wednesday + 3 * day;
  const shift = await record([[admin.actor, {
    kind: "OPEN", method: "SHIFT", title: "Cover the repair desk", leadId,
    source: "Workshop roster 3. Trained volunteers can take or release a session.",
    terms: `One volunteer for Saturday ${iso(saturday).slice(0, 10)}, 09:00–12:00 UTC. No continuing duty.`,
    fallback: "Leave the desk closed if nobody volunteers. The normal roster applies after this session.",
    eligibleIds: delegates, endsAt: iso(saturday + 12 * 3_600_000),
  }]]);

  return { team, cases: { shift, advice, consent, ballot } };
}
