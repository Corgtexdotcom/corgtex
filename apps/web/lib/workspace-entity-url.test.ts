import { expect, it } from "vitest";
import { resolveWorkspaceEntityUrl } from "./workspace-entity-url";
import { adviceRequestSelection } from "./components/AdviceRequestWindowNotice";

it.each(["Action", "Proposal", "Tension"])("links a %s invitation and copy to an exact request", type => {
  const path = `/workspaces/w/${type.toLowerCase()}s/item`;
  expect(resolveWorkspaceEntityUrl("w", type, "item")).toBe(path);
  const href = resolveWorkspaceEntityUrl("w", type, "item", "request-1");
  expect(href).toBe(`${path}?adviceRequestId=request-1#advice-requests`);
  expect(adviceRequestSelection({ adviceRequestId: "request-1", adviceCursor: "older" })).toEqual({ requestId: "request-1" });
});

it("never substitutes the first question for a malformed or ambiguous link", () => {
  for (const adviceRequestId of ["", "a".repeat(257), ["first", "second"], "a\0b"]) {
    expect(adviceRequestSelection({ adviceRequestId })).toEqual({ take: 0 });
  }
  expect(adviceRequestSelection({ adviceCursor: "older" })).toEqual({ cursor: "older" });
  expect(resolveWorkspaceEntityUrl("w", "Meeting", "m", "r")).toBe("/workspaces/w/meetings/m");
});
