import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishOwnWork, type OwnWorkInput } from "@/lib/own-work";

const f = vi.hoisted(() => ({
  actor: vi.fn(), support: vi.fn(), mcp: vi.fn(), guard: vi.fn(),
  membership: vi.fn(), human: vi.fn(), access: vi.fn(), create: vi.fn(),
  source: vi.fn(), error: class extends Error {
    constructor(public status: number) { super("Do not expose this"); }
  },
}));
vi.mock("@/lib/auth", () => ({ requirePageActor: f.actor }));
vi.mock("@/lib/demo-guard", () => ({ checkApiDemoGuard: f.guard }));
vi.mock("@corgtex/shared", () => ({
  getMcpOrigin: f.mcp,
  getSupportAuthorizationContext: f.support,
  prisma: { $transaction: (run: (tx: unknown) => Promise<unknown>) => run({ member: { findFirst: f.human } }) },
}));
vi.mock("@corgtex/domain", () => ({
  AppError: f.error, actionRequestSource: f.source, createAction: f.create,
  isGlobalOperator: (actor: typeof user) => actor.user.globalRole === "OPERATOR",
  humanMemberIdentityWhere: () => ({ kind: "HUMAN" }),
  requireWorkspaceMembership: f.membership, resolveSingleModuleAccess: f.access,
}));

const user = { kind: "user", user: { id: "self", globalRole: "USER" } };
const member = { id: "me", role: "ADMIN", isActive: true };
const input: OwnWorkInput = {
  workspaceId: "studio", memberId: "me", requestId: "23a2bdb5-62f7-4522-8f66-ea94071e5a91",
  title: " Cover the desk ", bodyMd: " Open by 10:00 UTC ", dueAt: "2028-02-29",
};

describe("personal action from Today", () => {
  beforeEach(() => {
    vi.stubEnv("CORGTEX_MEMBER_HOME", "1");
    f.actor.mockResolvedValue(user);
    f.membership.mockResolvedValue(member);
    f.human.mockResolvedValue({ id: member.id });
    f.access.mockResolvedValue("read");
    f.source.mockReturnValue({ type: "WEB_REQUEST", id: "stable" });
    f.create.mockResolvedValue({ id: "action" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("publishes for the signed-in member only and preserves the request identity after a lost response", async () => {
    f.create.mockRejectedValueOnce(new Error("Connection lost"));
    expect(await publishOwnWork(input)).toEqual({ status: "failed" });
    expect(await publishOwnWork(input)).toEqual({ status: "saved", actionId: "action" });
    expect(f.source).toHaveBeenCalledTimes(2);
    for (const args of f.source.mock.calls) expect(args).toEqual(["WEB_REQUEST", "self", "own-work:" + input.requestId]);
    expect(f.human).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: "studio", id: "me", userId: "self", kind: "HUMAN", isActive: true, mergedIntoMemberId: null,
        user: expect.objectContaining({ isSupportAccount: false, workspaceSupportGrants: { none: { workspaceId: "studio" } } }),
      }),
    }));
    for (const [actor, data] of f.create.mock.calls) {
      expect(actor).toEqual(user);
      expect(data).toEqual({
        workspaceId: "studio", assigneeMemberId: "me", title: "Cover the desk", bodyMd: "Open by 10:00 UTC",
        dueAt: new Date("2028-02-29T00:00:00.000Z"), isPrivate: false, source: { type: "WEB_REQUEST", id: "stable" },
        _tx: expect.objectContaining({ member: { findFirst: f.human } }),
      });
    }
  });

  it("keeps the date optional and suppresses internal error details", async () => {
    f.create.mockRejectedValueOnce(new f.error(409));
    expect(await publishOwnWork({ ...input, dueAt: "" })).toEqual({ status: "conflict" });
    expect(f.create.mock.calls[0][1].dueAt).toBeNull();
  });

  it.each([
    { requestId: "" }, { title: "   " }, { title: "a".repeat(161) }, { bodyMd: "" },
    { dueAt: "2027-02-29" }, { dueAt: "2030-01-01T00:00Z" }, { assigneeMemberId: "someone" }, { isPrivate: true },
  ])("rejects malformed or additional fields %j", async override => {
    expect(await publishOwnWork({ ...input, ...override })).toEqual({ status: "invalid" });
    expect(f.create).not.toHaveBeenCalled();
  });

  it.each([
    ["disabled", () => vi.stubEnv("CORGTEX_MEMBER_HOME", "0")],
    ["agent", () => f.actor.mockResolvedValue({ kind: "agent" })],
    ["MCP", () => f.mcp.mockReturnValue({ kind: "user" })],
    ["support account", () => f.actor.mockResolvedValue({ ...user, user: { ...user.user, isSupportAccount: true } })],
    ["operator", () => f.actor.mockResolvedValue({ ...user, user: { ...user.user, globalRole: "OPERATOR" } })],
    ["demo", () => f.guard.mockRejectedValue(new f.error(403))],
    ["support grant", () => f.support.mockReturnValue({ origin: { workspaceId: "studio" } })],
    ["changed identity", () => f.membership.mockResolvedValue({ ...member, id: "another" })],
    ["left", () => f.membership.mockResolvedValue({ ...member, isActive: false })],
    ["ineligible", () => f.human.mockResolvedValue(null)],
    ["module hidden", () => f.access.mockResolvedValue("none")],
  ] as const)("denies %s", async (_, setup) => {
    setup();
    expect(await publishOwnWork(input)).toEqual({ status: "unavailable" });
    expect(f.create).not.toHaveBeenCalled();
  });
});
