import { expect, it } from "vitest";
import { indexRoster } from "./member-roster";

it("keeps member labels distinct, private and independent of directory order", () => {
  const people = [" Jo ", "jo", "Sam", null, "  ", "Pat (pat@example.org)"].map((displayName, i) => ({
    id: String(i), practiceEpoch: i, user: { displayName },
  }));
  const directory = indexRoster(people);
  expect(Array.from(directory.values(), member => member.name)).toEqual([
    expect.stringMatching(/^Jo #[0-9a-f]{10}$/),
    expect.stringMatching(/^jo #[0-9a-f]{10}$/),
    "Sam",
    ...Array(3).fill(expect.stringMatching(/^#[0-9a-f]{10}$/)),
  ]);
  expect(new Set(Array.from(directory.values(), m => m.name.toLowerCase())).size).toBe(people.length);
  const reversed = indexRoster([...people].reverse());
  for (const { id, practiceEpoch } of people) {
    expect(directory.get(id)).toMatchObject({ id, practiceEpoch });
    expect(reversed.get(id)).toEqual(directory.get(id));
  }
});
