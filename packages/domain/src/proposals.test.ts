import { describe, expect, it, vi, beforeEach } from "vitest";
import { prisma } from "@corgtex/shared";
import { SOURCE_PERMISSION_POLICY_VERSION } from "./source-permission-epochs";

const lineageReadMocks = vi.hoisted(() => ({
  readable: vi.fn(async (_actor, _workspaceId, _kind, records) => new Set<string>(records.map((row: {id: string}) => row.id))),
  capture: vi.fn().mockResolvedValue([]),
}));

const makeTension = (id = "t-1", overrides = {}) => ({
  id, workspaceId: "ws-1", title: `Tension ${id}`, bodyMd: "Tension body", circleId: null, meetingId: null,
  assigneeMemberId: null, raisedByMemberId: null, proposalId: null, priority: 1, status: "OPEN", version: 1, ...overrides,
});
const makeAction = (id = "a-1", overrides = {}) => ({
  id, workspaceId: "ws-1", title: `Action ${id}`, bodyMd: "Action body", priority: 1, circleId: null,
  assigneeMemberId: null, dueAt: null, proposalId: null, status: "OPEN", version: 1, ...overrides,
});
const makeProposal = (id = "p-1", overrides = {}) => ({
  id, workspaceId: "ws-1", title: `Proposal ${id}`, bodyMd: "Proposal body", summary: null, circleId: null,
  ownerMemberId: null, priority: 0, status: "DRAFT", isPrivate: true, archivedAt: null, version: 1, ...overrides,
});

vi.mock("@corgtex/shared", () => ({
  prisma: {
    artifactInputLineage: { findFirst: vi.fn(async ({where}) => ({ origin: "HUMAN_ORIGINAL", contentHash: "a".repeat(64), rootsJson: [], inputsJson: [], epochProofVersion: 1,
      permissionEpochsJson: { version: 1, policyVersion: SOURCE_PERMISSION_POLICY_VERSION, entries: [{ kind: "Proposal", id: where.artifactId, epoch: "1" }, { kind: "Workspace", id: where.workspaceId, epoch: "1" }] } })) },
    proposal: {
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
    },
    member: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn(),
    },
    circle: {
      findUnique: vi.fn(),
    },
    adviceRequest: {findMany: vi.fn().mockResolvedValue([])},
    action: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    tension: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    policyCorpus: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
      upsert: vi.fn().mockResolvedValue({ id: "policy-1" }),
    },
    document: {
      findMany: vi.fn(),
    },
    workItemEvidence: {
      createMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
    workItemVersion: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
    workspacePermalink: {
      upsert: vi.fn(),
    },
    workspaceArchiveRecord: {
      create: vi.fn(),
    },
    event: {
      createMany: vi.fn(),
    },
    deliberationEntry: {
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    approvalFlow: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn(),
      update: vi.fn(async ({where, data}) => ({id: where.id, ...data})),
    },
    approvalDecision: {
      deleteMany: vi.fn(),
    },
    objection: {
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(async (cb) => cb(prisma)),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("./digest-lineage", async (importOriginal) => ({
  ...await importOriginal<typeof import("./digest-lineage")>(),
  captureReadableDigestInputs: vi.fn(async ({actor, workspaceId, kind, records}) => {
    const ids = await lineageReadMocks.readable(actor, workspaceId, kind, records);
    const admitted = records.filter((row: {id: string}) => ids.has(row.id));
    return {records: admitted, roots: await lineageReadMocks.capture(actor, workspaceId,
      admitted.map((row: {id: string}) => ({kind, id: row.id, snapshot: row})))};
  }),
}));
vi.mock("./source-lineage", async () => ({
  collectWorkItemReadSnapshot: vi.fn(async (_workspaceId: string, read: (tx: typeof prisma) => Promise<unknown>) => read(prisma)),
  currentArtifactInputRootsBatch: vi.fn(async (_db, _workspace, _kind, rows: Array<{id: string}>) => new Map(rows.map(row => [row.id, []]))),
  captureArtifactReadHeadObservation: async (read: () => Promise<unknown>) => ({value: await read(), heads: new Map()}),
  captureReadableWorkItemInputs: vi.fn(async (actor, workspaceId, kind, records) => {
    const ids = await lineageReadMocks.readable(actor, workspaceId, kind, records);
    return {ids, roots: await lineageReadMocks.capture(actor, workspaceId,
      records.filter((row: {id: string}) => ids.has(row.id)).map((row: {id: string}) => ({kind, id: row.id, snapshot: row}))), heads: new Map()};
  }),
  mergeLineageInputRoot: (previous: unknown, root: unknown) => previous ?? root,
  sealArtifactInputActor: (await import("./artifact-input-actor")).sealArtifactInputActor,
  isLineageKind: (value: unknown) => ["Proposal"].includes(String(value)),
  assertArtifactInputWriteFence: vi.fn().mockResolvedValue(undefined),
  advanceArchivedArtifactEnvelopeLineage: vi.fn().mockResolvedValue(false),
  isArtifactInputProofReadable: vi.fn().mockResolvedValue(true),
  withArtifactCountReleaseSnapshot: vi.fn(async (_actor, _workspaceId, _roots, _remote, finish) => finish({})),
  advanceHumanArtifactInputLineage: vi.fn().mockResolvedValue(true),
  captureHumanArtifactInputAdvance: vi.fn(),
  captureArtifactInputProof: lineageReadMocks.capture,
  captureArtifactInputSnapshotProof: vi.fn().mockResolvedValue([]),
  captureImmutableArtifactInputProof: vi.fn(async (_actor, _workspaceId, roots) => roots),
  invalidateArtifactInputLineage: vi.fn(),
  lineageContentFingerprint: vi.fn().mockReturnValue("a".repeat(64)),
  preserveUnknownArtifactInputSnapshot: vi.fn(),
  recordArtifactInputLineage: vi.fn(),
  currentArtifactInputRoots: vi.fn().mockResolvedValue([]),
  readableArtifactIds: lineageReadMocks.readable,
}));

vi.mock("./auth", () => ({
  isGlobalOperator: vi.fn((actor: any) => actor.kind === "user" && actor.user?.globalRole === "OPERATOR"),
  requireWorkspaceMembership: vi.fn().mockResolvedValue({
    id: "mem-1",
    workspaceId: "ws-1",
    userId: "u-1",
    role: "MEMBER",
    isActive: true,
  }),
  actorUserIdForWorkspace: vi.fn().mockResolvedValue("u-1"),
}));

vi.mock("./events", () => ({
  appendEvents: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./approvals", () => ({
  ensureApprovalFlow: vi.fn().mockResolvedValue({ id: "flow-1" }),
  preserveApprovalFlowHistory: vi.fn(),
  withdrawActiveApprovalFlowForSubject: vi.fn().mockResolvedValue(undefined),
  getApprovalPolicy: vi.fn().mockResolvedValue({
    mode: "CONSENT",
    decisionWindowHours: 168,
    requireProposalLink: false,
  }),
}));

vi.mock("@corgtex/models", () => ({
  defaultModelGateway: {
    extract: vi.fn(),
  },
}));

function words(count: number) {
  return Array.from({ length: count }, (_, index) => `word${index + 1}`).join(" ");
}

function expectCorpusLockBefore(write: ReturnType<typeof vi.fn>) {
  const raw = vi.mocked((prisma as any).$executeRaw);
  expect(raw).toHaveBeenCalledTimes(2);
  expect(raw.mock.invocationCallOrder[1]).toBeLessThan(write.mock.invocationCallOrder[0]);
}

describe("proposal AI summaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked((prisma as any).workItemVersion.findUnique).mockResolvedValue(null);
    vi.mocked((prisma as any).workItemVersion.create).mockResolvedValue({});
    vi.mocked((prisma as any).$executeRaw).mockResolvedValue({});
  });

  it("generates a saved summary for long proposals when requested", async () => {
    const { defaultModelGateway } = await import("@corgtex/models");
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(defaultModelGateway.extract).mockResolvedValueOnce({
      output: { summary: "Generated **summary** for the proposal." },
    } as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-ai",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Long proposal",
      summary: "Generated summary for the proposal.",
      bodyMd: words(130),
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Long proposal",
      bodyMd: words(130),
      includeAiSummary: true,
    });

    expect(defaultModelGateway.extract).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "ws-1",
      schemaHint: "{ summary: string }",
    }));
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        summary: "Generated summary for the proposal.",
      }),
    }));
  });

  it("summarizes a human original without treating an empty inherited proof as an artifact", async () => {
    const { isArtifactInputProofReadable } = await import("./source-lineage");
    const { defaultModelGateway } = await import("@corgtex/models");
    const { createProposal } = await import("./proposals");
    vi.mocked(isArtifactInputProofReadable).mockImplementation(async (_actor, _workspaceId, roots) => roots.length > 0);
    vi.mocked(defaultModelGateway.extract).mockImplementationOnce(async request => {
      await request.authorizeAttempt?.({ signal: request.signal! });
      return { output: { summary: "Human original summary" } } as never;
    });
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("p-human", { authorUserId: "u-1", bodyMd: words(130), summary: "Human original summary" }) as never);
    try {
      await expect(createProposal({ kind: "user", user: { id: "u-1" } } as never,
        { workspaceId: "ws-1", title: "Human original", bodyMd: words(130), includeAiSummary: true })).resolves.toMatchObject({ summary: "Human original summary" });
    } finally { vi.mocked(isArtifactInputProofReadable).mockResolvedValue(true); }
  });

  it("does not generate AI summaries for short proposals", async () => {
    const { defaultModelGateway } = await import("@corgtex/models");
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-short",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Short",
      summary: null,
      bodyMd: words(119),
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Short",
      bodyMd: words(119),
      includeAiSummary: true,
    });

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        summary: null,
      }),
    }));
  });

  it("keeps manual summaries for callers that do not opt into AI summaries", async () => {
    const { defaultModelGateway } = await import("@corgtex/models");
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-manual",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Manual summary",
      summary: "Manual summary",
      bodyMd: words(130),
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Manual summary",
      summary: " Manual summary ",
      bodyMd: words(130),
    });

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        summary: "Manual summary",
      }),
    }));
  });

  it("regenerates or clears summaries when draft edits choose the AI summary option", async () => {
    const { appendEvents } = await import("./events");
    const { defaultModelGateway } = await import("@corgtex/models");
    const { updateProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    const loaded = {
      id: "p-edit",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Old title",
      bodyMd: "Old body",
      status: "DRAFT",
      archivedAt: null,
      version: 1,
    } as any;
    // Admission read plus final-transaction reload.
    vi.mocked(prisma.proposal.findUnique)
      .mockResolvedValueOnce(loaded)
      .mockResolvedValueOnce(loaded);
    vi.mocked(defaultModelGateway.extract).mockResolvedValueOnce({
      output: { summary: "Updated AI summary." },
    } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-edit",
      title: "Old title",
      bodyMd: words(130),
      summary: "Updated AI summary.",
      status: "DRAFT",
      version: 2,
    } as any);

    await updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-edit",
      bodyMd: words(130),
      includeAiSummary: true,
      expectedVersion: 1,
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "p-edit" }),
      data: expect.objectContaining({
        bodyMd: words(130),
        summary: "Updated AI summary.",
        version: 2,
      }),
    }));
    expect((prisma as any).workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        entityType: "Proposal",
        entityId: "p-edit",
        version: 1,
        changedFields: expect.arrayContaining(["bodyMd", "summary"]),
      }),
    }));
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        type: "proposal.updated",
        aggregateType: "Proposal",
        aggregateId: "p-edit",
        payload: expect.objectContaining({
          proposalId: "p-edit",
          fields: expect.arrayContaining(["bodyMd", "summary"]),
        }),
      }),
    ]);

    vi.clearAllMocks();
    vi.mocked((prisma as any).workItemVersion.findUnique).mockResolvedValue(null);
    vi.mocked((prisma as any).workItemVersion.create).mockResolvedValue({});
    vi.mocked((prisma as any).$executeRaw).mockResolvedValue({});
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-edit",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Old title",
      bodyMd: words(130),
      summary: "Updated AI summary.",
      status: "DRAFT",
      archivedAt: null,
      version: 2,
    } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-edit",
      summary: null,
      status: "DRAFT",
      version: 3,
    } as any);

    await updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-edit",
      bodyMd: words(130),
      includeAiSummary: false,
      expectedVersion: 2,
    });

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        summary: null,
        version: 3,
      }),
    }));
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        type: "proposal.updated",
        aggregateId: "p-edit",
        payload: expect.objectContaining({
          proposalId: "p-edit",
          fields: expect.arrayContaining(["summary"]),
        }),
      }),
    ]);
  });
});

describe("proposal creation visibility", () => {
  it("rejects private agent conversion before reading the source tension or generating a summary", async () => {
    const {createProposalFromTension} = await import("./proposals");
    await expect(createProposalFromTension({kind: "agent", workspaceIds: ["ws-1"]} as any,
      {workspaceId: "ws-1", sourceTensionId: "private-parent"})).rejects.toMatchObject({code: "PRIVATE_AGENT_ARTIFACT_UNSUPPORTED"});
    expect(prisma.tension.findFirst).not.toHaveBeenCalled();
    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });
  it.each(["credential-a", "credential-b"])("rejects private creation by %s before duplicate reads or writes", async credentialId => {
    const {createProposal} = await import("./proposals");
    const credential = {kind: "agent", authProvider: "credential", credentialId, workspaceIds: ["ws-1"], scopes: ["support:write"]} as any;
    await expect(createProposal(credential, {workspaceId: "ws-1", title: "Private", bodyMd: "Private", authorMemberId: "member-owner"})).rejects.toMatchObject({code: "PRIVATE_AGENT_ARTIFACT_UNSUPPORTED"});
    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(prisma.proposal.findMany).not.toHaveBeenCalled();
    expect(prisma.proposal.findFirst).not.toHaveBeenCalled();
  });
  it("rejects public agent creation without complete inputs before looking for duplicates", async () => {
    const {createProposal} = await import("./proposals");
    await expect(createProposal({kind: "agent", workspaceIds: ["ws-1"]} as any, {...{workspaceId: "ws-1", title: "Private", bodyMd: "Private", authorMemberId: "member-owner"}, isPrivate: false}))
      .rejects.toMatchObject({code: "UNKNOWN_LINEAGE"});
    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(prisma.proposal.findMany).not.toHaveBeenCalled();
  });

  beforeEach(() => { vi.clearAllMocks(); });

  it("creates private draft proposals by default", async () => {
    const { appendEvents } = await import("./events");
    const { getApprovalPolicy, ensureApprovalFlow } = await import("./approvals");
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-private",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Private proposal",
      status: "DRAFT",
      isPrivate: true,
      publishedAt: null,
    } as any);

    await expect(createProposal(actor, {
      workspaceId: "ws-1",
      title: "Private proposal",
      bodyMd: "Proposal body",
      priority: 3,
    })).resolves.toMatchObject({
      id: "p-private",
      status: "DRAFT",
      isPrivate: true,
      publishedAt: null,
    });

    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "DRAFT",
        priority: 3,
        isPrivate: true,
        publishedAt: null,
        autoApproveAt: null,
      }),
    }));
    expect(getApprovalPolicy).not.toHaveBeenCalled();
    expect(ensureApprovalFlow).not.toHaveBeenCalled();
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ type: "proposal.created" }),
      ]),
    );
  });

  it("creates unchecked-private proposals as open public records with an active approval flow", async () => {
    const { appendEvents } = await import("./events");
    const { getApprovalPolicy, ensureApprovalFlow } = await import("./approvals");
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-public",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Public proposal",
      status: "OPEN",
      isPrivate: false,
      publishedAt: new Date("2026-05-26T12:00:00.000Z"),
    } as any);
    vi.mocked(prisma.approvalFlow.update).mockResolvedValueOnce({ id: "flow-1", status: "ACTIVE" } as any);

    await expect(createProposal(actor, {
      workspaceId: "ws-1",
      title: "Public proposal",
      bodyMd: "Proposal body",
      isPrivate: false,
    })).resolves.toMatchObject({
      id: "p-public",
      status: "OPEN",
      isPrivate: false,
    });

    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "OPEN",
        isPrivate: false,
        publishedAt: expect.any(Date),
        autoApproveAt: null,
      }),
    }));
    expect(getApprovalPolicy).toHaveBeenCalledWith("ws-1", "PROPOSAL");
    expect(ensureApprovalFlow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: "ws-1",
      subjectType: "PROPOSAL",
      subjectId: "p-public",
    }));
    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({
        status: "ACTIVE",
        openedAt: expect.any(Date),
        closesAt: expect.any(Date),
      }),
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "proposal.opened",
        entityId: "p-public",
        meta: { flowId: "flow-1" },
      }),
    }));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          type: "proposal.opened",
          aggregateId: "p-public",
          payload: expect.objectContaining({
            proposalId: "p-public",
            flowId: "flow-1",
            title: "Public proposal",
          }),
        }),
      ]),
    );
  });

  it("validates and stores an active human proposal owner", async () => {
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce({ id: "mem-owner" });
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-owned",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      ownerMemberId: "mem-owner",
      title: "Owned proposal",
      status: "DRAFT",
      isPrivate: true,
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Owned proposal",
      bodyMd: "Proposal body",
      ownerMemberId: " mem-owner ",
    });

    expect((prisma as any).member.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "mem-owner",
        workspaceId: "ws-1",
        isActive: true,
      }),
      select: { id: true },
    }));
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        ownerMemberId: "mem-owner",
      }),
    }));
  });

  it("defaults an omitted proposal owner to the creator's active human member", async () => {
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce({ id: "mem-1" });
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-default-owner",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      ownerMemberId: "mem-1",
      title: "Default-owned proposal",
      status: "DRAFT",
      isPrivate: true,
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Default-owned proposal",
      bodyMd: "Proposal body",
    });

    expect((prisma as any).member.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: "ws-1",
        userId: "u-1",
        isActive: true,
      }),
      select: { id: true },
    }));
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        ownerMemberId: "mem-1",
      }),
    }));
  });

  it("keeps an explicitly null proposal owner empty", async () => {
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-no-owner",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      ownerMemberId: null,
      title: "Ownerless proposal",
      status: "DRAFT",
      isPrivate: true,
    } as any);

    await createProposal(actor, {
      workspaceId: "ws-1",
      title: "Ownerless proposal",
      bodyMd: "Proposal body",
      ownerMemberId: null,
    });

    expect((prisma as any).member.findFirst).not.toHaveBeenCalled();
    expect(prisma.proposal.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        ownerMemberId: null,
      }),
    }));
  });

  it("rejects proposal owners that are not active human members in the workspace", async () => {
    const { createProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce(null);

    await expect(createProposal(actor, {
      workspaceId: "ws-1",
      title: "Owned proposal",
      bodyMd: "Proposal body",
      ownerMemberId: "system-member",
    })).rejects.toThrow("Proposal owner must be an active human member in the same workspace.");
    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });
});

describe("proposal owner updates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked((prisma as any).workItemVersion.findUnique).mockResolvedValue(null);
    vi.mocked((prisma as any).workItemVersion.create).mockResolvedValue({});
    vi.mocked((prisma as any).$executeRaw).mockResolvedValue({});
  });

  it("records version history when the proposal owner changes", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-owner-change",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      ownerMemberId: null,
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "DRAFT",
      archivedAt: null,
      version: 1,
    } as any);
    vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce({ id: "mem-owner" });
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-owner-change",
      ownerMemberId: "mem-owner",
      version: 2,
    } as any);

    await updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-owner-change",
      ownerMemberId: "mem-owner",
      expectedVersion: 1,
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "p-owner-change" }),
      data: expect.objectContaining({
        ownerMemberId: "mem-owner",
        version: 2,
      }),
    }));
    expect((prisma as any).workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        entityType: "Proposal",
        entityId: "p-owner-change",
        version: 1,
        changedFields: ["ownerMemberId"],
        previousState: expect.objectContaining({
          ownerMemberId: null,
        }),
      }),
    }));
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        type: "proposal.updated",
        aggregateType: "Proposal",
        aggregateId: "p-owner-change",
        payload: expect.objectContaining({
          proposalId: "p-owner-change",
          fields: expect.arrayContaining(["ownerMemberId"]),
        }),
      }),
    ]);
  });

  it("blocks proposal owners from editing open proposal content when they are not the author or admin", async () => {
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const actor = { kind: "user", user: { id: "u-owner" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValueOnce({
      id: "mem-owner",
      workspaceId: "ws-1",
      userId: "u-owner",
      role: "MEMBER",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-open-owned",
      workspaceId: "ws-1",
      authorUserId: "u-author",
      ownerMemberId: "mem-owner",
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "OPEN",
      archivedAt: null,
      version: 1,
    } as any);

    await expect(updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-open-owned",
      title: "Owner edit",
    })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });

    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it("rejects stale collaborative proposal edits when the proposal changes before write", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const actor = { kind: "user", user: { id: "u-author" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValueOnce({
      id: "mem-author",
      workspaceId: "ws-1",
      userId: "u-author",
      role: "MEMBER",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-open-author",
      workspaceId: "ws-1",
      authorUserId: "u-author",
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "OPEN",
      archivedAt: null,
      version: 1,
      isPrivate: false,
    } as any);
    vi.mocked(prisma.proposal.update).mockRejectedValueOnce({ code: "P2025" });

    await expect(updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-open-author",
      title: "Stale edit",
      expectedVersion: 1,
    })).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      message: "The record changed before this update could be applied. Please refresh and try again.",
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith({
      where: {
        id: "p-open-author",
        workspaceId: "ws-1",
        archivedAt: null,
        status: "OPEN",
        isPrivate: false,
        version: 1,
      },
      data: expect.any(Object),
    });
    expect(appendEvents).not.toHaveBeenCalled();
  });

  it("honors expectedVersion and succeeds if it matches current version", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const actor = { kind: "user", user: { id: "u-author" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValueOnce({
      id: "mem-author",
      workspaceId: "ws-1",
      userId: "u-author",
      role: "MEMBER",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-open-author",
      workspaceId: "ws-1",
      authorUserId: "u-author",
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "OPEN",
      archivedAt: null,
      version: 1,
      isPrivate: false,
    } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ id: "p-open-author", version: 2 } as any);

    await expect(updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-open-author",
      title: "Versioned edit",
      expectedVersion: 1,
    })).resolves.toMatchObject({
      id: "p-open-author",
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith({
      where: {
        id: "p-open-author",
        workspaceId: "ws-1",
        archivedAt: null,
        status: "OPEN",
        isPrivate: false,
        version: 1,
      },
      data: expect.objectContaining({
        version: 2,
      }),
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.workItemVersion.create).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        type: "proposal.updated",
        aggregateType: "Proposal",
        aggregateId: "p-open-author",
        payload: expect.objectContaining({
          proposalId: "p-open-author",
          fields: expect.arrayContaining(["title"]),
        }),
      }),
    ]);
  });

  it("honors expectedVersion and rejects early if it does not match current version without side effects", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const { defaultModelGateway } = await import("@corgtex/models");
    const actor = { kind: "user", user: { id: "u-author" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValueOnce({
      id: "mem-author",
      workspaceId: "ws-1",
      userId: "u-author",
      role: "MEMBER",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-open-author",
      workspaceId: "ws-1",
      authorUserId: "u-author",
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "OPEN",
      archivedAt: null,
      version: 3,
      isPrivate: false,
    } as any);

    await expect(updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-open-author",
      title: "Versioned edit",
      bodyMd: words(130),
      includeAiSummary: true,
      expectedVersion: 2,
    })).rejects.toMatchObject({
      status: 409,
      code: "VERSION_CONFLICT",
      message: "The record changed before this update could be applied. Please refresh and try again.",
    });

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.workItemVersion.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(appendEvents).not.toHaveBeenCalled();
  });

  it("rejects 0, negative, or fractional expectedVersion as invalid input even on no-op", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const { defaultModelGateway } = await import("@corgtex/models");
    const actor = { kind: "user", user: { id: "u-author" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValue({
      id: "mem-author",
      workspaceId: "ws-1",
      userId: "u-author",
      role: "MEMBER",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValue({
      id: "p-open-author",
      workspaceId: "ws-1",
      authorUserId: "u-author",
      title: "Old title",
      summary: null,
      bodyMd: "Old body",
      priority: 0,
      circleId: null,
      status: "OPEN",
      archivedAt: null,
      version: 1,
      isPrivate: false,
    } as any);

    for (const invalidVersion of [0, -1, 1.5]) {
      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-open-author",
        bodyMd: words(130),
        includeAiSummary: true,
        expectedVersion: invalidVersion,
      })).rejects.toMatchObject({
        status: 400,
        code: "INVALID_INPUT",
      });
    }

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect((prisma as any).workItemVersion.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(appendEvents).not.toHaveBeenCalled();
  });

  it("serializes concurrent AI-summary updates so only the winning update calls the gateway and the loser receives VERSION_CONFLICT at admission before extract", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");
    const { defaultModelGateway } = await import("@corgtex/models");
    const actor = { kind: "user", user: { id: "u-author" } } as any;

    vi.mocked(requireWorkspaceMembership).mockResolvedValue({ id: "mem-author", workspaceId: "ws-1", userId: "u-author", role: "MEMBER", isActive: true } as any);
    vi.mocked(defaultModelGateway.extract).mockResolvedValue({ output: { summary: "Generated AI Summary" } } as any);

    let current: any = { id: "p-concurrent-ai", workspaceId: "ws-1", authorUserId: "u-author", title: "Concurrent AI Proposal", summary: null, bodyMd: "Initial body", priority: 0, circleId: null, status: "OPEN", archivedAt: null, version: 1, isPrivate: false };
    let markWinnerApplied!: () => void;
    const winnerApplied = new Promise<void>((resolve) => { markWinnerApplied = resolve; });

    vi.mocked((prisma.proposal as any).findUnique).mockImplementation(async () => current);
    vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => { current = { ...current, ...data, version: 2 }; markWinnerApplied(); return current; });

    const params = { workspaceId: "ws-1", proposalId: "p-concurrent-ai", bodyMd: words(130), includeAiSummary: true, expectedVersion: 1 };
    const winnerPromise = updateProposal(actor, params);
    // The loser only starts after the winner's write has landed, so its stale
    // expectedVersion is rejected at admission, before any gateway call.
    await winnerApplied;
    const loserPromise = updateProposal(actor, params);
    const [res1, res2] = await Promise.allSettled([winnerPromise, loserPromise]);

    expect(res1.status).toBe("fulfilled");
    expect(res2.status).toBe("rejected");
    if (res2.status === "rejected") expect(res2.reason).toMatchObject({ status: 409, code: "VERSION_CONFLICT" });

    expect(defaultModelGateway.extract).toHaveBeenCalledTimes(1);
    expect(prisma.proposal.update).toHaveBeenCalledTimes(1);
    expect((prisma as any).workItemVersion.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledTimes(1);
  });
});

describe("updateProposal AI-summary transaction scope", () => {
  const actor = { kind: "user", user: { id: "u-1" } } as any;
  const baseProposal = (overrides = {}) => ({
    id: "p-scope",
    workspaceId: "ws-1",
    authorUserId: "u-1",
    title: "Scope title",
    summary: null,
    bodyMd: "Scope body",
    priority: 0,
    circleId: null,
    ownerMemberId: null,
    status: "OPEN",
    isPrivate: false,
    archivedAt: null,
    version: 1,
    ...overrides,
  });

  const expectNoInferenceNoWrites = async () => {
    const { appendEvents } = await import("./events");
    const { defaultModelGateway } = await import("@corgtex/models");
    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect((prisma as any).workItemVersion.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(appendEvents).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { defaultModelGateway } = await import("@corgtex/models");
    vi.mocked(defaultModelGateway.extract).mockReset();
    const { requireWorkspaceMembership } = await import("./auth");
    vi.mocked(requireWorkspaceMembership).mockReset().mockResolvedValue({
      id: "mem-1", workspaceId: "ws-1", userId: "u-1", role: "MEMBER", isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockReset();
    vi.mocked((prisma as any).workItemVersion.findUnique).mockResolvedValue(null);
    vi.mocked((prisma as any).workItemVersion.create).mockResolvedValue({});
    vi.mocked((prisma as any).$executeRaw).mockResolvedValue({});
  });

  describe("admission rejection (group 1)", () => {
    it.each([
      ["archived proposal", baseProposal({ archivedAt: new Date() }), {}, { status: 400, code: "INVALID_STATE" }],
      ["resolved proposal", baseProposal({ status: "RESOLVED" }), {}, { status: 400, code: "INVALID_STATE" }],
      ["missing proposal", null, {}, { status: 404, code: "NOT_FOUND" }],
      ["cross-workspace proposal", baseProposal({ workspaceId: "ws-other" }), {}, { status: 404, code: "NOT_FOUND" }],
      ["unauthorized actor", baseProposal({ authorUserId: "u-other" }), {}, { status: 403, code: "FORBIDDEN" }],
      ["empty title", baseProposal(), { title: "   " }, { status: 400, code: "INVALID_INPUT" }],
      ["empty body", baseProposal(), { bodyMd: "   " }, { status: 400, code: "INVALID_INPUT" }],
    ])("rejects %s before any gateway call or write", async (_name, proposal, overrides, expected) => {
      const { updateProposal } = await import("./proposals");
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(proposal as any);
      await expect(updateProposal(actor, {
        workspaceId: "ws-1", proposalId: "p-scope", bodyMd: words(130), includeAiSummary: true, expectedVersion: 1, ...overrides,
      })).rejects.toMatchObject(expected);
      await expectNoInferenceNoWrites();
    });

    it.each(["missing", "archived", "cross-workspace"])(
      "rejects a %s circle before any gateway call or write",
      async (variant) => {
        const { updateProposal } = await import("./proposals");
        vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal() as any);
        vi.mocked((prisma as any).circle.findUnique).mockResolvedValueOnce(variant === "missing" ? null : {
          id: "circle-1",
          workspaceId: variant === "cross-workspace" ? "ws-other" : "ws-1",
          archivedAt: variant === "archived" ? new Date() : null,
        });
        await expect(updateProposal(actor, {
          workspaceId: "ws-1", proposalId: "p-scope", bodyMd: words(130), includeAiSummary: true, circleId: "circle-1", expectedVersion: 1,
        })).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
        await expectNoInferenceNoWrites();
      },
    );

    it("rejects an unresolvable ownerMemberId at admission before any gateway call or write", async () => {
      const { updateProposal } = await import("./proposals");
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal() as any);
      vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce(null);

      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        bodyMd: words(130),
        includeAiSummary: true,
        ownerMemberId: "mem-missing",
        expectedVersion: 1,
      })).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

      await expectNoInferenceNoWrites();
    });
  });

  it("runs the model gateway outside any transaction and before the final advisory lock (group 2)", async () => {
    const { defaultModelGateway } = await import("@corgtex/models");
    const { updateProposal } = await import("./proposals");

    let depth = 0;
    const log: string[] = [];
    const extractDepths: number[] = [];
    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => {
      depth += 1;
      try {
        return await cb(prisma);
      } finally {
        depth -= 1;
      }
    });
    vi.mocked((prisma as any).$executeRaw).mockImplementation(async () => { log.push("lock"); });
    vi.mocked(defaultModelGateway.extract).mockImplementation(async () => {
      extractDepths.push(depth);
      log.push("extract");
      return { output: { summary: "Probe summary." } } as any;
    });

    const loaded = baseProposal({ bodyMd: words(130) });
    // Admission read plus final-transaction reload.
    vi.mocked(prisma.proposal.findUnique).mockResolvedValue(loaded as any);
    vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => ({ ...loaded, ...data }));

    try {
      await updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        title: "Probe title",
        includeAiSummary: true,
        expectedVersion: 1,
      });
    } finally {
      vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => cb(prisma));
    }

    expect(extractDepths).toEqual([0]);
    expect(log.indexOf("extract")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("extract")).toBeLessThan(log.indexOf("lock"));
  });

  describe("deferred generation with injected drift (group 3)", () => {
    const runDriftScenario = async (
      params: Record<string, unknown>,
      drifted: Record<string, unknown>,
      admissionOverrides: Record<string, unknown> = {},
      expected: Record<string, unknown> = { status: 409, code: "VERSION_CONFLICT" },
      afterStarted?: () => void,
    ) => {
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");
      const base = baseProposal({ bodyMd: words(130), ...admissionOverrides });

      let releaseExtract!: (value: unknown) => void;
      let markExtractStarted!: () => void;
      const extractGate = new Promise((resolve) => { releaseExtract = resolve; });
      const extractStarted = new Promise<void>((resolve) => { markExtractStarted = resolve; });
      vi.mocked(defaultModelGateway.extract).mockImplementationOnce(() => {
        markExtractStarted();
        return extractGate as any;
      });
      // Admission read, then the final-transaction reload returns drifted state.
      vi.mocked(prisma.proposal.findUnique)
        .mockResolvedValueOnce(base as any)
        .mockResolvedValueOnce({ ...base, ...drifted } as any);

      const promise = updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        includeAiSummary: true,
        expectedVersion: base.version,
        ...params,
      } as any);
      const rejection = expect(promise).rejects.toMatchObject(expected);
      await Promise.race([extractStarted, promise.then(() => { throw new Error("Update completed before model admission"); })]);
      expect(defaultModelGateway.extract).toHaveBeenCalledTimes(1);
      afterStarted?.();
      releaseExtract({ output: { summary: "Drifted summary." } });

      await rejection;
      expect(defaultModelGateway.extract).toHaveBeenCalledTimes(1);
      await expectNoInferenceNoWritesExceptExtract();
    };

    const expectNoInferenceNoWritesExceptExtract = async () => {
      const { appendEvents } = await import("./events");
      expect(prisma.proposal.update).not.toHaveBeenCalled();
      expect((prisma as any).workItemVersion.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(appendEvents).not.toHaveBeenCalled();
    };

    it("rejects with 409 VERSION_CONFLICT when the version drifts before the final transaction", async () => {
      await runDriftScenario(
        { bodyMd: words(140), expectedVersion: 1 },
        { version: 2 },
      );
    });

    it("rejects with 409 VERSION_CONFLICT when the stored title drifts under a body-only edit", async () => {
      await runDriftScenario(
        { bodyMd: words(140) },
        { title: "Changed under the caller" },
      );
    });

    it("rejects with 409 VERSION_CONFLICT when the stored bodyMd drifts under a title-only edit", async () => {
      await runDriftScenario(
        { title: "Caller supplied title" },
        { bodyMd: words(150) },
      );
    });

    it("rejects with 409 VERSION_CONFLICT when the lifecycle drifts (status or archive) before the final transaction", async () => {
      await runDriftScenario(
        { bodyMd: words(140) },
        { status: "RESOLVED" },
      );

      vi.clearAllMocks();
      vi.mocked((prisma as any).workItemVersion.findUnique).mockResolvedValue(null);
      vi.mocked((prisma as any).workItemVersion.create).mockResolvedValue({});
      vi.mocked((prisma as any).$executeRaw).mockResolvedValue({});

      await runDriftScenario(
        { bodyMd: words(140) },
        { archivedAt: new Date() },
      );
    });

    it("rejects with 409 VERSION_CONFLICT when publication changes proposal visibility during inference", async () => {
      await runDriftScenario(
        { bodyMd: words(140) },
        { isPrivate: false, publishedAt: new Date() },
        { status: "DRAFT", isPrivate: true },
      );
    });

    it("rejects when the selected circle becomes invalid during inference", async () => {
      vi.mocked((prisma as any).circle.findUnique)
        .mockResolvedValueOnce({ id: "circle-1", workspaceId: "ws-1", archivedAt: null })
        .mockResolvedValueOnce(null);
      await runDriftScenario({ bodyMd: words(140), circleId: "circle-1" }, {});
    });

    it.each([
      ["deactivated", null, { status: 403, code: "NOT_A_MEMBER" }],
      ["demoted", { id: "mem-1", userId: "u-1", role: "MEMBER", isActive: true }, { status: 403, code: "FORBIDDEN" }],
    ])("rejects a %s member after inference before any write", async (_label, finalMembership, expected) => {
      const { requireWorkspaceMembership } = await import("./auth");
      vi.mocked(requireWorkspaceMembership).mockResolvedValue({
        id: "mem-1", workspaceId: "ws-1", userId: "u-1", role: "ADMIN", isActive: true,
      } as any);
      await runDriftScenario({ bodyMd: words(140) }, {}, { authorUserId: "u-other" }, expected, () => {
        if (finalMembership) vi.mocked(requireWorkspaceMembership).mockResolvedValue(finalMembership as any);
        else vi.mocked(requireWorkspaceMembership).mockRejectedValue(expected);
      });
      expect(requireWorkspaceMembership).toHaveBeenCalledTimes(3);
    });
  });

  it("writes exactly one history row, update, audit row, and proposal.updated event on success (group 4)", async () => {
    const { appendEvents } = await import("./events");
    const { defaultModelGateway } = await import("@corgtex/models");
    const { updateProposal } = await import("./proposals");

    const loaded = baseProposal({ bodyMd: words(130) });
    vi.mocked(prisma.proposal.findUnique).mockResolvedValue(loaded as any);
    vi.mocked(defaultModelGateway.extract).mockResolvedValueOnce({
      output: { summary: "Generated **bold** summary." },
    } as any);
    vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => ({ ...loaded, ...data }));

    await updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-scope",
      bodyMd: words(140),
      includeAiSummary: true,
      expectedVersion: 1,
    });

    expect((prisma as any).workItemVersion.create).toHaveBeenCalledTimes(1);
    expect(prisma.proposal.update).toHaveBeenCalledTimes(1);
    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "p-scope", version: 1 }),
      data: expect.objectContaining({
        bodyMd: words(140),
        summary: "Generated bold summary.",
        version: 2,
      }),
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "proposal.updated", entityType: "Proposal", entityId: "p-scope" }),
    }));
    expect(appendEvents).toHaveBeenCalledTimes(1);
    expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        type: "proposal.updated",
        aggregateType: "Proposal",
        aggregateId: "p-scope",
        payload: expect.objectContaining({
          proposalId: "p-scope",
          fields: expect.arrayContaining(["bodyMd", "summary"]),
        }),
      }),
    ]);
  });

  describe("required observed version (group 5)", () => {
    it("rejects omitted expectedVersion before model cost or writes", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");

      const base = baseProposal({ bodyMd: words(130) });
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(base as any);

      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        bodyMd: words(140),
        includeAiSummary: true,
      })).rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });

      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.proposal.update).not.toHaveBeenCalled();
      expect(appendEvents).not.toHaveBeenCalled();
    });

    it("rejects drifted AI inputs with 409, never persists the generated summary, and emits no event", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");

      const base = baseProposal({ bodyMd: words(130) });
      vi.mocked(prisma.proposal.findUnique)
        .mockResolvedValueOnce(base as any)
        .mockResolvedValueOnce({ ...base, bodyMd: words(150) } as any);
      vi.mocked(defaultModelGateway.extract).mockResolvedValueOnce({
        output: { summary: "Stale summary." },
      } as any);

      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        title: "Caller supplied title",
        includeAiSummary: true,
        expectedVersion: 1,
      })).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });

      expect(defaultModelGateway.extract).toHaveBeenCalledTimes(1);
      expect(prisma.proposal.update).not.toHaveBeenCalled();
      expect(appendEvents).not.toHaveBeenCalled();
    });
  });

  describe("threshold and disable paths (group 6)", () => {
    it("makes no gateway call at or below the word threshold, sets summary to null, and emits one event", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");

      const loaded = baseProposal();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValue(loaded as any);
      vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => ({ ...loaded, ...data }));

      await updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        bodyMd: words(100),
        includeAiSummary: true,
        expectedVersion: 1,
      });

      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ summary: null }),
      }));
      expect(appendEvents).toHaveBeenCalledTimes(1);
    });

    it("makes no gateway call when includeAiSummary is false, clears the summary, and emits one event", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");

      const loaded = baseProposal({ bodyMd: words(130), summary: "Existing summary." });
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(loaded as any);
      vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => ({ ...loaded, ...data }));

      await updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        includeAiSummary: false,
        expectedVersion: 1,
      });

      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ summary: null }),
      }));
      expect(appendEvents).toHaveBeenCalledTimes(1);
      expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
        expect.objectContaining({
          type: "proposal.updated",
          payload: expect.objectContaining({
            proposalId: "p-scope",
            fields: expect.arrayContaining(["summary"]),
          }),
        }),
      ]);
    });

    it("keeps an explicit summary when includeAiSummary is unset and emits one event", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");

      const loaded = baseProposal({ bodyMd: words(130) });
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(loaded as any);
      vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => ({ ...loaded, ...data }));

      await updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-scope",
        summary: "  Manual summary  ",
        expectedVersion: 1,
      });

      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ summary: "Manual summary" }),
      }));
      expect(appendEvents).toHaveBeenCalledTimes(1);
      expect(appendEvents).toHaveBeenCalledWith(expect.anything(), [
        expect.objectContaining({
          type: "proposal.updated",
          payload: expect.objectContaining({
            proposalId: "p-scope",
            fields: expect.arrayContaining(["summary"]),
          }),
        }),
      ]);
    });
  });

  it("short-circuits a no-op update without any history, update, audit, or event write", async () => {
    const { appendEvents } = await import("./events");
    const { updateProposal } = await import("./proposals");

    const loaded = baseProposal();
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(loaded as any);

    const result = await updateProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-scope",
      title: "Scope title",
      expectedVersion: 1,
    });

    expect(result).toBe(loaded);
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect((prisma as any).workItemVersion.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(appendEvents).not.toHaveBeenCalled();
  });

  it("does not return a proposal whose input permissions were revoked through a no-op update", async () => {
    const { updateProposal } = await import("./proposals");
    const { readableArtifactIds } = await import("./source-lineage");
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal() as any);
    vi.mocked(readableArtifactIds).mockResolvedValueOnce(new Set());

    await expect(updateProposal(actor, {
      workspaceId: "ws-1", proposalId: "p-scope", title: "Scope title", expectedVersion: 1,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it("rejects missing versions for same-value content and summary intent without effects", async () => {
    const { appendEvents } = await import("./events");
    const { defaultModelGateway } = await import("@corgtex/models");
    const { updateProposal } = await import("./proposals");
    vi.mocked(prisma.proposal.findUnique).mockResolvedValue(baseProposal() as any);

    for (const params of [
      { title: "Scope title" },
      { includeAiSummary: false },
      { title: "Changed title", includeAiSummary: true },
    ]) {
      await expect(updateProposal(actor, { workspaceId: "ws-1", proposalId: "p-scope", ...params }))
        .rejects.toMatchObject({ status: 400, code: "INVALID_INPUT" });
    }

    expect(defaultModelGateway.extract).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.workItemVersion.create).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(appendEvents).not.toHaveBeenCalled();
  });
});

describe("listProposals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.proposal.findMany).mockResolvedValue([]);
    vi.mocked((prisma.proposal as any).count).mockResolvedValue(0);
  });

  it("combines member filters with the existing privacy filter", async () => {
    const { listProposals } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1", globalRole: "USER" } } as any;

    await listProposals(actor, "ws-1", { memberId: "mem-1", circleId: "circle-1", sort: "date" });

    expect(prisma.proposal.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: "ws-1",
        circleId: "circle-1",
        OR: [
          { isPrivate: false },
          { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
        ],
      }),
      orderBy: [
        { createdAt: "desc" },
        { id: "desc" },
      ],
      take: 100,
    }));
    expect(prisma.proposal.count).not.toHaveBeenCalled();
  });
});

describe("resolveProposal", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("requires a resolution note", async () => {
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    await expect(resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
      outcome: "ADOPTED",
      decisionMd: "   ",
    })).rejects.toThrow("Resolution note is required.");
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it("resolves a draft proposal directly and publishes it", async () => {
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-1",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Async standup policy",
      bodyMd: "Body",
      circleId: "circle-1",
      status: "DRAFT",
      isPrivate: true,
      publishedAt: null,
      archivedAt: null,
    } as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Async standup policy",
      bodyMd: "Body",
      circleId: "circle-1",
      status: "RESOLVED",
      resolutionOutcome: "NOT_ADOPTED",
      decisionMd: "Closed from draft.",
      isPrivate: false,
      decidedAt: new Date("2026-05-02T12:00:00.000Z"),
    } as any);

    await expect(resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
      outcome: "NOT_ADOPTED",
      decisionMd: "Closed from draft.",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "RESOLVED",
      resolutionOutcome: "NOT_ADOPTED",
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "RESOLVED",
        resolutionOutcome: "NOT_ADOPTED",
        decisionMd: "Closed from draft.",
        isPrivate: false,
        publishedAt: expect.any(Date),
      }),
    }));
  });

  it("adopts an open proposal, closes the approval flow, and syncs policy corpus", async () => {
    const { appendEvents } = await import("./events");
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-1",
      workspaceId: "ws-1",
      authorUserId: "u-2",
      title: "Async standup policy",
      bodyMd: "Body",
      circleId: "circle-1",
      status: "OPEN",
      publishedAt: new Date("2026-05-01T12:00:00.000Z"),
    } as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "flow-1", status: "ACTIVE" } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Async standup policy",
      bodyMd: "Body",
      circleId: "circle-1",
      status: "RESOLVED",
      resolutionOutcome: "ADOPTED",
      decisionMd: "Consent round completed.",
      decidedAt: new Date("2026-05-02T12:00:00.000Z"),
    } as any);

    await expect(resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
      outcome: "ADOPTED",
      decisionMd: "Consent round completed.",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "RESOLVED",
      resolutionOutcome: "ADOPTED",
    });

    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "RESOLVED",
        resolutionOutcome: "ADOPTED",
        decisionMd: "Consent round completed.",
        autoApproveAt: null,
        isPrivate: false,
      }),
    }));
    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({
        status: "APPROVED",
        closedAt: expect.any(Date),
      }),
    }));
    expect(prisma.policyCorpus.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { proposalId: "p-1" },
    }));
    expectCorpusLockBefore(vi.mocked(prisma.policyCorpus.upsert));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          type: "proposal.approved",
          payload: expect.objectContaining({ subjectId: "p-1", outcome: "ADOPTED" }),
        }),
      ]),
    );
  });

  it("resolves a non-adopted proposal without creating policy corpus", async () => {
    const { appendEvents } = await import("./events");
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "agent", authProvider: "bootstrap" } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-2",
      workspaceId: "ws-1",
      title: "Do not adopt",
      bodyMd: "Body",
      status: "OPEN",
      publishedAt: null,
    } as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "flow-2", status: "ACTIVE" } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-2",
      status: "RESOLVED",
      resolutionOutcome: "NOT_ADOPTED",
    } as any);

    await resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-2",
      outcome: "NOT_ADOPTED",
      decisionMd: "Open objections changed the decision.",
      lineageCopied: true,
      lineageRoots: [{ kind: "ArtifactInputSnapshot", id: "full-model-inputs", fingerprint: "b".repeat(64) }],
    });

    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-2" },
      data: expect.objectContaining({ status: "REJECTED" }),
    }));
    expect(prisma.policyCorpus.upsert).not.toHaveBeenCalled();
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          type: "proposal.rejected",
          payload: expect.objectContaining({ subjectId: "p-2", outcome: "NOT_ADOPTED" }),
        }),
      ]),
    );
  });

  it("withdraws an open proposal without creating policy corpus", async () => {
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-3",
      workspaceId: "ws-1",
      title: "Withdraw this",
      bodyMd: "Body",
      status: "OPEN",
      publishedAt: null,
    } as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "flow-3", status: "ACTIVE" } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-3",
      status: "RESOLVED",
      resolutionOutcome: "WITHDRAWN",
    } as any);

    await resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-3",
      outcome: "WITHDRAWN",
      decisionMd: "Author withdrew after discussion.",
    });

    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-3" },
      data: expect.objectContaining({ status: "WITHDRAWN" }),
    }));
    expect(prisma.policyCorpus.upsert).not.toHaveBeenCalled();
  });

  it("links resolution evidence when resolving a proposal", async () => {
    const { resolveProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({
      id: "p-4",
      workspaceId: "ws-1",
      title: "Resolve with evidence",
      bodyMd: "Body",
      status: "OPEN",
      publishedAt: null,
    } as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "flow-4", status: "ACTIVE" } as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      id: "p-4",
      status: "RESOLVED",
      resolutionOutcome: "WITHDRAWN",
    } as any);
    vi.mocked((prisma as any).document.findMany).mockResolvedValueOnce([{ id: "doc-1" }]);
    vi.mocked((prisma as any).workItemEvidence.createMany).mockResolvedValueOnce({ count: 1 });

    await resolveProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-4",
      outcome: "WITHDRAWN",
      decisionMd: "Withdrawn after review.",
      evidenceDocumentIds: ["doc-1", "doc-1"],
    });

    expect((prisma as any).workItemEvidence.createMany).toHaveBeenCalledWith({
      data: [{
        workspaceId: "ws-1",
        entityType: "Proposal",
        entityId: "p-4",
        documentId: "doc-1",
        purpose: "resolution_evidence",
      }],
      skipDuplicates: true,
    });
  });
});

describe("getProposal", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("applies the privacy filter to direct proposal lookups", async () => {
    const { getProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");

    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce({
      id: "p-private",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Private proposal",
      bodyMd: "Body",
      isPrivate: true,
    } as any);

    const actor = { kind: "user", user: { id: "u-1" } } as any;
    await getProposal(actor, { workspaceId: "ws-1", proposalId: "p-private" });

    expect(requireWorkspaceMembership).toHaveBeenCalledWith({
      actor,
      workspaceId: "ws-1",
    });
    expect(prisma.proposal.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "p-private",
        workspaceId: "ws-1",
        archivedAt: null,
        OR: [
          { isPrivate: false },
          { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
        ],
      },
      include: expect.objectContaining({circle: true}),
    }));
  });

  it("does not expose private proposals to non-authors by direct id", async () => {
    const { getProposal } = await import("./proposals");

    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce(null);

    const actor = { kind: "user", user: { id: "u-2" } } as any;
    await expect(getProposal(actor, { workspaceId: "ws-1", proposalId: "p-private" })).rejects.toThrow("Proposal not found.");
  });

  it("lets workspace admins see private proposal drafts", async () => {
    const { getProposal } = await import("./proposals");
    const { requireWorkspaceMembership } = await import("./auth");

    vi.mocked(requireWorkspaceMembership).mockResolvedValueOnce({
      id: "mem-admin",
      workspaceId: "ws-1",
      userId: "u-admin",
      role: "ADMIN",
      isActive: true,
    } as any);
    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce({
      id: "p-private",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Private proposal",
      bodyMd: "Body",
      isPrivate: true,
      status: "DRAFT",
    } as any);

    const actor = { kind: "user", user: { id: "u-admin", globalRole: "USER" } } as any;
    await expect(getProposal(actor, { workspaceId: "ws-1", proposalId: "p-private" })).resolves.toMatchObject({
      id: "p-private",
    });

    expect(prisma.proposal.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: "p-private",
        workspaceId: "ws-1",
        archivedAt: null,
        OR: [
          { isPrivate: false },
          { isPrivate: true, status: "DRAFT" },
        ],
      },
    }));
  });
});

describe("createProposalFromTension", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("creates a private draft proposal from a visible tension, links the tension, and leaves tension status unchanged", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-1",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Reimbursements are slow",
      bodyMd: "The current flow takes two weeks.",
      circleId: "circle-1",
      meetingId: null,
      proposalId: null,
      status: "OPEN",
    } as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-1",
      workspaceId: "ws-1",
      ownerMemberId: "mem-1",
      title: "Resolve tension: Reimbursements are slow",
      bodyMd: "Draft body",
      status: "DRAFT",
      isPrivate: true,
    } as any);
    vi.mocked((prisma as any).member.findFirst).mockResolvedValueOnce({ id: "mem-1" });
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-1", proposalId: "p-1" } as any);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-1",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "DRAFT",
      isPrivate: true,
    });

    expect(prisma.tension.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: "t-1",
        workspaceId: "ws-1",
        archivedAt: null,
        OR: [
          { isPrivate: false },
          { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
        ],
      }),
    }));
    expect(prisma.proposal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "ws-1",
        authorUserId: "u-1",
        title: "Resolve tension: Reimbursements are slow",
        summary: "Proposal drafted from tension: Reimbursements are slow",
        bodyMd: expect.stringContaining("The current flow takes two weeks."),
        circleId: "circle-1",
        ownerMemberId: "mem-1",
        isPrivate: true,
        publishedAt: null,
      }),
    });
    expect(prisma.tension.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "t-1" }),
      data: expect.objectContaining({ proposalId: "p-1" }),
    }));
  });

  it("checks duplicates before creating a proposal from a tension", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;
    const draftBody = [
      "## Tension",
      "",
      "The current flow takes two weeks.",
      "",
      "## Proposal",
      "",
      "Describe the governance change that would reduce or resolve this tension.",
      "",
      "## Safe-to-try check",
      "",
      "- What risk does this introduce?",
      "- How will we know it helped?",
    ].join("\n");

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-1",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Reimbursements are slow",
      bodyMd: "The current flow takes two weeks.",
      circleId: "circle-1",
      meetingId: null,
      proposalId: null,
      priority: 2,
      status: "OPEN",
    } as any);
    vi.mocked(prisma.proposal.findMany).mockResolvedValueOnce([
      {
        id: "p-existing",
        workspaceId: "ws-1",
        title: "Resolve tension: Reimbursements are slow",
        bodyMd: draftBody,
        summary: "Proposal drafted from tension: Reimbursements are slow",
        status: "OPEN",
        isPrivate: false,
        ownerMemberId: null,
        archivedAt: null,
        createdAt: new Date("2026-07-20T10:00:00.000Z"),
        updatedAt: new Date("2026-07-20T10:05:00.000Z"),
      } as any,
    ]);
    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce({
      id: "p-existing",
      workspaceId: "ws-1",
      title: "Resolve tension: Reimbursements are slow",
      bodyMd: draftBody,
      summary: "Proposal drafted from tension: Reimbursements are slow",
      status: "OPEN",
      isPrivate: false,
      ownerMemberId: null,
      author: null,
      ownerMember: null,
      circle: null,
      tensions: [],
      actions: [],
      adviceProcess: null,
    } as any);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-1",
      duplicateGuard: { onExact: "use_existing" },
    })).resolves.toMatchObject({ id: "p-existing" });

    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(prisma.tension.update).not.toHaveBeenCalled();
  });

  it("links source tensions and related actions when updating a duplicate proposal", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;
    const sourceTension = {
      id: "t-1",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Pricing handoff is unclear",
      bodyMd: "Sales and finance need the same handoff.",
      circleId: "circle-1",
      meetingId: null,
      proposalId: null,
      priority: 2,
      status: "OPEN",
    };
    const draftBody = [
      "## Tension",
      "",
      "Sales and finance need the same handoff.",
      "",
      "## Proposal",
      "",
      "Describe the governance change that would reduce or resolve this tension.",
      "",
      "## Safe-to-try check",
      "",
      "- What risk does this introduce?",
      "- How will we know it helped?",
    ].join("\n");
    const existingProposal = {
      id: "p-existing",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Resolve tension: Pricing handoff is unclear",
      bodyMd: draftBody,
      summary: "Proposal drafted from tension: Pricing handoff is unclear",
      priority: 1,
      status: "DRAFT",
      isPrivate: true,
      ownerMemberId: null,
      archivedAt: null,
      version: 1,
      createdAt: new Date("2026-07-20T10:00:00.000Z"),
      updatedAt: new Date("2026-07-20T10:05:00.000Z"),
    };

    vi.mocked(prisma.tension.findFirst)
      .mockResolvedValueOnce(sourceTension as any)
      .mockResolvedValueOnce(sourceTension as any);
    vi.mocked(prisma.proposal.findMany).mockResolvedValueOnce([
      {
        ...existingProposal,
        actions: [],
        tensions: [],
      } as any,
    ]);
    vi.mocked(prisma.action.findMany).mockResolvedValue([
      { id: "a-1", proposalId: null },
      { id: "a-2", proposalId: null },
    ] as any);
    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce({
      ...existingProposal,
      author: null,
      ownerMember: null,
      circle: null,
      tensions: [],
      actions: [],
      adviceProcess: null,
    } as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(existingProposal as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce({
      ...existingProposal,
      priority: 2,
      version: 2,
    } as any);
    vi.mocked(prisma.action.updateMany).mockResolvedValueOnce({ count: 2 } as any);
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-1", proposalId: "p-existing" } as any);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-1",
      relatedActionIds: ["a-1", "a-2"],
      duplicateGuard: {
        resolution: "update_existing",
        targetEntityId: "p-existing",
      },
    })).resolves.toMatchObject({ id: "p-existing" });

    expect(prisma.tension.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "t-1" }),
      data: expect.objectContaining({ proposalId: "p-existing" }),
    }));
    expect(prisma.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "p-existing" }),
      data: expect.objectContaining({
        priority: 2,
      }),
    }));
    expect(prisma.action.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "a-1" }),
      data: expect.objectContaining({ proposalId: "p-existing" }),
    }));
    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });

  it("keeps an explicitly null proposal-from-tension owner empty", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-no-owner",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Document ownership",
      bodyMd: "No owner should be set.",
      circleId: null,
      meetingId: null,
      proposalId: null,
      status: "OPEN",
    } as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-no-owner-from-tension",
      workspaceId: "ws-1",
      ownerMemberId: null,
      title: "Resolve tension: Document ownership",
      status: "DRAFT",
      isPrivate: true,
    } as any);
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-no-owner", proposalId: "p-no-owner-from-tension" } as any);

    await createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-no-owner",
      ownerMemberId: null,
    });

    expect((prisma as any).member.findFirst).not.toHaveBeenCalled();
    expect(prisma.proposal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ownerMemberId: null,
      }),
    });
  });

  it("creates an open public proposal from a tension when private is unchecked", async () => {
    const { appendEvents } = await import("./events");
    const { getApprovalPolicy, ensureApprovalFlow } = await import("./approvals");
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-public",
      workspaceId: "ws-1",
      authorUserId: "u-1",
      title: "Reimbursements are slow",
      bodyMd: "The current flow takes two weeks.",
      circleId: "circle-1",
      meetingId: null,
      proposalId: null,
      status: "OPEN",
    } as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({
      id: "p-public-from-tension",
      workspaceId: "ws-1",
      title: "Resolve tension: Reimbursements are slow",
      bodyMd: "Draft body",
      status: "OPEN",
      isPrivate: false,
      publishedAt: new Date("2026-05-26T12:00:00.000Z"),
    } as any);
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-public", proposalId: "p-public-from-tension" } as any);
    vi.mocked(prisma.approvalFlow.update).mockResolvedValueOnce({ id: "flow-1", status: "ACTIVE" } as any);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-public",
      isPrivate: false,
    })).resolves.toMatchObject({
      id: "p-public-from-tension",
      status: "OPEN",
      isPrivate: false,
    });

    expect(prisma.proposal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: "OPEN",
        isPrivate: false,
        publishedAt: expect.any(Date),
        autoApproveAt: null,
      }),
    });
    expect(getApprovalPolicy).toHaveBeenCalledWith("ws-1", "PROPOSAL");
    expect(ensureApprovalFlow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      workspaceId: "ws-1",
      subjectType: "PROPOSAL",
      subjectId: "p-public-from-tension",
    }));
    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({
        status: "ACTIVE",
        openedAt: expect.any(Date),
        closesAt: expect.any(Date),
      }),
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "proposal.opened",
        entityId: "p-public-from-tension",
      }),
    }));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          type: "proposal.opened",
          aggregateId: "p-public-from-tension",
          payload: expect.objectContaining({
            proposalId: "p-public-from-tension",
            flowId: "flow-1",
          }),
        }),
      ]),
    );
  });

  it("links selected same-workspace actions to the drafted proposal", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-1",
      title: "Clarify policy",
      bodyMd: null,
      circleId: null,
      meetingId: null,
      proposalId: null,
    } as any);
    vi.mocked(prisma.action.findMany).mockResolvedValueOnce([
      { id: "a-1", proposalId: null },
      { id: "a-2", proposalId: null },
    ] as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce({ id: "p-2", title: "Resolve tension: Clarify policy" } as any);
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-1", proposalId: "p-2" } as any);
    vi.mocked(prisma.action.updateMany).mockResolvedValueOnce({ count: 2 } as any);

    await createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-1",
      relatedActionIds: ["a-1", "a-2"],
    });

    expect(prisma.action.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: { in: ["a-1", "a-2"] },
        workspaceId: "ws-1",
        archivedAt: null,
        OR: [
          { isPrivate: false },
          { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
        ],
      },
    }));
    expect(prisma.action.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "a-1" }),
      data: expect.objectContaining({ proposalId: "p-2" }),
    }));
  });

  it("rejects missing, hidden, archived, or cross-workspace source tensions", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce(null);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-missing",
    })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });

    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects hidden, missing, archived, or cross-workspace related actions", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce({
      id: "t-1",
      title: "Clarify policy",
      bodyMd: null,
      circleId: null,
      meetingId: null,
      proposalId: null,
    } as any);
    vi.mocked(prisma.action.findMany).mockResolvedValueOnce([{ id: "a-1", proposalId: null }] as any);

    await expect(createProposalFromTension(actor, {
      workspaceId: "ws-1",
      sourceTensionId: "t-1",
      relatedActionIds: ["a-1", "a-missing"],
    })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });

    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });
});

describe("submitProposal event payload", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("emits proposal.opened event with title in the payload", async () => {
    const { appendEvents } = await import("./events");

    // Mock findUnique used inside submitProposal to fetch the draft
    (prisma.proposal as any).findUnique = vi.fn().mockResolvedValue({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Adopt async standup policy",
      authorUserId: "u-1",
      status: "DRAFT",
      archivedAt: null,
    });

    (prisma.proposal as any).update = vi.fn().mockResolvedValue({
      id: "p-1",
      status: "OPEN",
    });
    vi.mocked((prisma as any).approvalFlow.update).mockResolvedValue({});

    const { submitProposal } = await import("./proposals");
    const actor = { kind: "user", user: { id: "u-1" } } as any;

    await submitProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
    });

    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({
          type: "proposal.opened",
          payload: expect.objectContaining({
            title: "Adopt async standup policy",
          }),
        }),
      ]),
    );
  });

  it("returns an open proposal to draft and clears stale approval state", async () => {
    const { appendEvents } = await import("./events");
    const { returnProposalToDraft } = await import("./proposals");

    (prisma.proposal as any).findUnique = vi.fn().mockResolvedValue({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Adopt async standup policy",
      authorUserId: "u-1",
      status: "OPEN",
      archivedAt: null,
    });
    vi.mocked((prisma as any).approvalFlow.findUnique).mockResolvedValue({ id: "flow-1" });
    vi.mocked((prisma as any).approvalDecision.deleteMany).mockResolvedValue({ count: 2 });
    vi.mocked((prisma as any).objection.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma as any).approvalFlow.update).mockResolvedValue({});
    vi.mocked((prisma as any).deliberationEntry.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma.proposal as any).update).mockResolvedValue({
      id: "p-1",
      status: "DRAFT",
      isPrivate: true,
      publishedAt: null,
      autoApproveAt: null,
    });

    const actor = { kind: "user", user: { id: "u-1" } } as any;
    await expect(returnProposalToDraft(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "DRAFT",
      isPrivate: true,
    });

    expect((prisma as any).approvalDecision.deleteMany).toHaveBeenCalledWith({ where: { flowId: "flow-1" } });
    expect((prisma as any).objection.deleteMany).toHaveBeenCalledWith({ where: { flowId: "flow-1" } });
    expect((prisma as any).approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({
        status: "DRAFT",
        openedAt: null,
        closesAt: null,
        closedAt: null,
      }),
    }));
    expect((prisma.proposal as any).update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "DRAFT",
        isPrivate: true,
        publishedAt: null,
        autoApproveAt: null,
      }),
    }));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ type: "proposal.returned_to_draft" }),
      ]),
    );
  });

  it("returns a resolved proposal to draft and clears resolution and policy state", async () => {
    const { returnProposalToDraft } = await import("./proposals");

    vi.mocked((prisma.proposal as any).findUnique).mockResolvedValue({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Adopt async standup policy",
      authorUserId: "u-1",
      status: "RESOLVED",
      resolutionOutcome: "ADOPTED",
      decisionMd: "Approved.",
      decidedAt: new Date("2026-05-01T12:00:00.000Z"),
      archivedAt: null,
    });
    vi.mocked((prisma as any).approvalFlow.findUnique).mockResolvedValue({ id: "flow-1" });
    vi.mocked((prisma as any).approvalDecision.deleteMany).mockResolvedValue({ count: 2 });
    vi.mocked((prisma as any).objection.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma as any).approvalFlow.update).mockResolvedValue({});
    vi.mocked((prisma as any).policyCorpus.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma as any).deliberationEntry.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma.proposal as any).update).mockResolvedValue({
      id: "p-1",
      status: "DRAFT",
      isPrivate: true,
      resolutionOutcome: null,
      decisionMd: null,
      decidedAt: null,
    });

    const actor = { kind: "user", user: { id: "u-1" } } as any;
    await expect(returnProposalToDraft(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "DRAFT",
      isPrivate: true,
    });

    expect((prisma as any).policyCorpus.deleteMany).toHaveBeenCalledWith({ where: { proposalId: "p-1" } });
    expectCorpusLockBefore(vi.mocked((prisma as any).policyCorpus.deleteMany));
    expect((prisma.proposal as any).update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "DRAFT",
        resolutionOutcome: null,
        decisionMd: null,
        decidedAt: null,
        isPrivate: true,
      }),
    }));
  });

  it("reopens a resolved proposal and clears stale approval and policy state", async () => {
    const { appendEvents } = await import("./events");
    const { requireWorkspaceMembership } = await import("./auth");
    const { reopenProposal } = await import("./proposals");

    vi.mocked((prisma.proposal as any).findUnique).mockResolvedValue({
      id: "p-1",
      workspaceId: "ws-1",
      title: "Adopt async standup policy",
      authorUserId: "u-1",
      status: "RESOLVED",
      resolutionOutcome: "ADOPTED",
      decisionMd: "Approved.",
      decidedAt: new Date("2026-05-01T12:00:00.000Z"),
      publishedAt: new Date("2026-04-30T12:00:00.000Z"),
      archivedAt: null,
    });
    vi.mocked((prisma as any).approvalFlow.findUnique).mockResolvedValue({
      id: "flow-1",
      openedAt: new Date("2026-04-30T12:00:00.000Z"),
    });
    vi.mocked((prisma as any).approvalDecision.deleteMany).mockResolvedValue({ count: 2 });
    vi.mocked((prisma as any).objection.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma as any).policyCorpus.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked((prisma as any).approvalFlow.update).mockResolvedValue({});
    vi.mocked((prisma.proposal as any).update).mockResolvedValue({
      id: "p-1",
      status: "OPEN",
      resolutionOutcome: null,
      decisionMd: null,
      decidedAt: null,
    });

    const actor = { kind: "user", user: { id: "u-1" } } as any;
    await expect(reopenProposal(actor, {
      workspaceId: "ws-1",
      proposalId: "p-1",
    })).resolves.toMatchObject({
      id: "p-1",
      status: "OPEN",
    });

    expect(requireWorkspaceMembership).toHaveBeenCalledWith({ actor, workspaceId: "ws-1" });
    expect(prisma.approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({ status: "DRAFT", openedAt: null, closesAt: null, closedAt: null }),
    }));
    expect(prisma.approvalFlow.update).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({ status: "ACTIVE", openedAt: expect.any(Date), closesAt: null }),
    }));
    expect((prisma as any).policyCorpus.deleteMany).toHaveBeenCalledWith({ where: { proposalId: "p-1" } });
    expectCorpusLockBefore(vi.mocked((prisma as any).policyCorpus.deleteMany));
    expect((prisma.proposal as any).update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "OPEN",
        resolutionOutcome: null,
        decisionMd: null,
        decidedAt: null,
        isPrivate: false,
      }),
    }));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ type: "proposal.reopened" }),
      ]),
    );
  });

  it("reopens resolved proposals through a support repair and removes adopted policy rows", async () => {
    const { appendEvents } = await import("./events");
    const { supportReopenResolvedProposals } = await import("./proposals");

    vi.mocked((prisma.proposal as any).findMany).mockResolvedValueOnce([
      {
        id: "p-1",
        workspaceId: "ws-1",
        title: "Adopt async standup policy",
        authorUserId: "u-1",
        status: "RESOLVED",
        resolutionOutcome: "ADOPTED",
        decisionMd: "System auto-adopted this proposal.",
        decidedAt: new Date("2026-05-01T10:00:00.000Z"),
        publishedAt: new Date("2026-04-30T10:00:00.000Z"),
        archivedAt: null,
      },
    ]);
    vi.mocked((prisma as any).approvalFlow.findUnique).mockResolvedValueOnce({
      id: "flow-1",
      openedAt: new Date("2026-04-30T10:00:00.000Z"),
    });
    vi.mocked((prisma as any).approvalDecision.deleteMany).mockResolvedValueOnce({ count: 2 });
    vi.mocked((prisma as any).objection.deleteMany).mockResolvedValueOnce({ count: 1 });
    vi.mocked((prisma as any).approvalFlow.update).mockResolvedValueOnce({ id: "flow-1", status: "ACTIVE" });
    vi.mocked((prisma as any).policyCorpus.deleteMany).mockResolvedValueOnce({ count: 1 });
    vi.mocked((prisma.proposal as any).update).mockResolvedValueOnce({
      id: "p-1",
      status: "OPEN",
    });

    const actor = {
      kind: "agent",
      authProvider: "control-plane",
      label: "Corgtex Support",
      workspaceIds: ["ws-1"],
      scopes: ["support:write", "proposals:write"],
    } as any;

    await expect(supportReopenResolvedProposals(actor, {
      workspaceId: "ws-1",
      proposalIds: ["p-1"],
      reason: "Undo accidental system auto-resolution for the customer workspace.",
    })).resolves.toEqual({
      workspaceId: "ws-1",
      reopened: [
        {
          id: "p-1",
          status: "OPEN",
          flowId: "flow-1",
          approvalDecisionsDeleted: 2,
          objectionsDeleted: 1,
          policyCorpusRowsDeleted: 1,
        },
      ],
    });

    expect((prisma as any).approvalDecision.deleteMany).toHaveBeenCalledWith({ where: { flowId: "flow-1" } });
    expect((prisma as any).objection.deleteMany).toHaveBeenCalledWith({ where: { flowId: "flow-1" } });
    expect((prisma as any).approvalFlow.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "flow-1" },
      data: expect.objectContaining({
        status: "ACTIVE",
        closesAt: null,
        closedAt: null,
      }),
    }));
    expect((prisma as any).policyCorpus.deleteMany).toHaveBeenCalledWith({
      where: { proposalId: "p-1" },
    });
    expectCorpusLockBefore(vi.mocked((prisma as any).policyCorpus.deleteMany));
    expect((prisma.proposal as any).update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "p-1" },
      data: expect.objectContaining({
        status: "OPEN",
        resolutionOutcome: null,
        decisionMd: null,
        decidedAt: null,
        autoApproveAt: null,
        isPrivate: false,
      }),
    }));
    expect((prisma as any).auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: "proposal.support_reopened_resolved",
        entityId: "p-1",
        meta: expect.objectContaining({
          reason: "Undo accidental system auto-resolution for the customer workspace.",
          previousResolutionOutcome: "ADOPTED",
          approvalDecisionsDeleted: 2,
          objectionsDeleted: 1,
          policyCorpusRowsDeleted: 1,
        }),
      }),
    }));
    expect(appendEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ type: "proposal.support_reopened_resolved" }),
      ]),
    );
  });

  describe("Proposal link versioning & rollback regressions", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("atomically records prior history and increments version on source Tension and related Actions during proposal creation", async () => {
      const { createProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;

      vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce(makeTension("t-versioned", { version: 1 }) as any);
      vi.mocked(prisma.action.findMany).mockResolvedValueOnce([makeAction("a-versioned", { version: 4 })] as any);
      vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("p-versioned") as any);
      vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-versioned", version: 2 } as any);
      vi.mocked(prisma.action.update).mockResolvedValueOnce({ id: "a-versioned", version: 5 } as any);

      await createProposal(actor, {
        workspaceId: "ws-1",
        title: "Versioned link proposal",
        bodyMd: "Proposal body",
        sourceTensionId: "t-versioned",
        relatedActionIds: ["a-versioned"],
      });

      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Tension", entityId: "t-versioned", version: 1, changedFields: ["proposalId"] }),
      }));
      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Action", entityId: "a-versioned", version: 4, changedFields: ["proposalId"] }),
      }));
      expect(prisma.tension.update).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          id: "t-versioned",
          workspaceId: "ws-1",
          archivedAt: null,
          proposalId: null,
          version: 1,
          OR: [
            { isPrivate: false },
            { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
          ],
        },
        data: { proposalId: "p-versioned", version: 2 },
      }));
      expect(prisma.action.update).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          id: "a-versioned",
          workspaceId: "ws-1",
          archivedAt: null,
          proposalId: null,
          version: 4,
          OR: [
            { isPrivate: false },
            { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
          ],
        },
        data: { proposalId: "p-versioned", version: 5 },
      }));
    });

    it("atomically records prior history and increments version during createProposalFromTension", async () => {
      const { createProposalFromTension } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;

      vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce(makeTension("t-from-tension", { version: 3 }) as any);
      vi.mocked(prisma.action.findMany).mockResolvedValueOnce([makeAction("a-from-tension", { version: 2 })] as any);
      vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("p-from-tension") as any);
      vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-from-tension", version: 4 } as any);
      vi.mocked(prisma.action.update).mockResolvedValueOnce({ id: "a-from-tension", version: 3 } as any);

      await createProposalFromTension(actor, {
        workspaceId: "ws-1",
        sourceTensionId: "t-from-tension",
        relatedActionIds: ["a-from-tension"],
      });

      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Tension", entityId: "t-from-tension", version: 3, changedFields: ["proposalId"] }),
      }));
      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Action", entityId: "a-from-tension", version: 2, changedFields: ["proposalId"] }),
      }));
    });

    it("atomically records prior history and increments version on source Tension and related Actions during duplicate proposal update_existing path", async () => {
      const { createProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;
      const existingProposal = makeProposal("p-existing", { title: "Duplicate proposal", bodyMd: "Proposal body" });

      vi.mocked(prisma.proposal.findMany).mockResolvedValueOnce([existingProposal as any]);
      vi.mocked(prisma.proposal.findFirst).mockResolvedValue(existingProposal as any);
      vi.mocked(prisma.proposal.findUnique).mockResolvedValue(existingProposal as any);
      vi.mocked(prisma.tension.findFirst).mockResolvedValue(makeTension("t-dup", { version: 2 }) as any);
      vi.mocked(prisma.action.findMany).mockResolvedValue([makeAction("a-dup", { version: 3 })] as any);
      vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-dup", version: 3 } as any);
      vi.mocked(prisma.action.update).mockResolvedValueOnce({ id: "a-dup", version: 4 } as any);

      await createProposal(actor, {
        workspaceId: "ws-1",
        title: "Duplicate proposal",
        bodyMd: "Proposal body",
        sourceTensionId: "t-dup",
        relatedActionIds: ["a-dup"],
        duplicateGuard: { resolution: "update_existing", targetEntityId: "p-existing" },
      });

      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Tension", entityId: "t-dup", version: 2, changedFields: ["proposalId"] }),
      }));
      expect(prisma.workItemVersion.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ entityType: "Action", entityId: "a-dup", version: 3, changedFields: ["proposalId"] }),
      }));
      expect(prisma.tension.update).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          id: "t-dup",
          workspaceId: "ws-1",
          archivedAt: null,
          proposalId: null,
          version: 2,
          OR: [
            { isPrivate: false },
            { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
          ],
        },
        data: { proposalId: "p-existing", version: 3 },
      }));
      expect(prisma.action.update).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          id: "a-dup",
          workspaceId: "ws-1",
          archivedAt: null,
          proposalId: null,
          version: 3,
          OR: [
            { isPrivate: false },
            { isPrivate: true, status: "DRAFT", authorUserId: "u-1" },
          ],
        },
        data: { proposalId: "p-existing", version: 4 },
      }));
    });

    it("rolls back transaction and returns 409 VERSION_CONFLICT when action link CAS fails, preventing downstream audit and events", async () => {
      const { appendEvents } = await import("./events");
      const { createProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;

      vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce(makeTension("t-rollback") as any);
      vi.mocked(prisma.action.findMany).mockResolvedValueOnce([makeAction("a-rollback")] as any);
      vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("p-rollback") as any);
      vi.mocked(prisma.tension.update).mockResolvedValueOnce({ id: "t-rollback", version: 2 } as any);
      vi.mocked(prisma.action.update).mockRejectedValueOnce({ code: "P2025" });
      vi.mocked(prisma.auditLog.create).mockClear();
      vi.mocked(appendEvents).mockClear();

      await expect(createProposal(actor, {
        workspaceId: "ws-1",
        title: "Rollback proposal",
        bodyMd: "Proposal body",
        sourceTensionId: "t-rollback",
        relatedActionIds: ["a-rollback"],
      })).rejects.toMatchObject({
        status: 409,
        code: "VERSION_CONFLICT",
      });

      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(appendEvents).not.toHaveBeenCalled();
    });
  });

  describe("Remediation items 8 & 12 proposal regressions", () => {
    it("fails updateProposal with includeAiSummary when the proposal is archived at admission and never calls model gateway", async () => {
      const { appendEvents } = await import("./events");
      const { defaultModelGateway } = await import("@corgtex/models");
      const { updateProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;

      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(makeProposal("p-archived-lock", { archivedAt: new Date(), status: "OPEN" }) as any);
      vi.mocked(defaultModelGateway.extract).mockClear();

      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId: "p-archived-lock",
        includeAiSummary: true,
        title: "Long long title long long title",
        bodyMd: words(200),
      })).rejects.toMatchObject({
        status: 400,
        code: "INVALID_STATE",
      });

      // Rejected at admission, before any lock, gateway call, or write.
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.proposal.update).not.toHaveBeenCalled();
      expect(prisma.workItemVersion.create).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
      expect(appendEvents).not.toHaveBeenCalled();
    });

    it("serializes the real generic Proposal archive writer with an AI-summary update and rejects before model usage", async () => {
      const { defaultModelGateway } = await import("@corgtex/models");
      const { archiveWorkspaceArtifact } = await import("./archive");
      const { updateProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;
      const proposalId = "p-generic-archive-ai";
      const priorVersion = 4;
      let current = makeProposal(proposalId, {
        authorUserId: "u-1",
        status: "OPEN",
        isPrivate: false,
        version: priorVersion,
      }) as any;

      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked((prisma.proposal as any).findFirst).mockImplementation(async () => current);
      vi.mocked((prisma.proposal as any).findUnique).mockImplementation(async () => current);
      vi.mocked((prisma.proposal as any).update).mockImplementation(async ({ data }: any) => {
        current = { ...current, ...data };
        return current;
      });
      vi.mocked((prisma as any).workspacePermalink.upsert).mockResolvedValue({});
      vi.mocked((prisma as any).workspaceArchiveRecord.create).mockResolvedValue({});
      vi.mocked((prisma as any).auditLog.create).mockResolvedValue({});
      vi.mocked(defaultModelGateway.extract).mockClear();

      await archiveWorkspaceArtifact(actor, {
        workspaceId: "ws-1",
        entityType: "Proposal",
        entityId: proposalId,
        reason: "Superseded",
      });

      await expect(updateProposal(actor, {
        workspaceId: "ws-1",
        proposalId,
        title: "Long long title long long title",
        bodyMd: words(200),
        includeAiSummary: true,
        expectedVersion: priorVersion,
      })).rejects.toMatchObject({ status: 400, code: "INVALID_STATE" });

      const proposalLocks = vi.mocked(prisma.$executeRaw).mock.calls
        .map((call, index) => ({ key: call[1], order: vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[index] }))
        .filter((call) => call.key === `Proposal:${proposalId}`);
      // Only the archive writer acquires the proposal lock; the AI-summary
      // update is rejected at admission before locking or model usage.
      expect(proposalLocks).toHaveLength(1);
      expect(proposalLocks[0].order).toBeLessThan(vi.mocked((prisma.proposal as any).findFirst).mock.invocationCallOrder[0]);
      expect(prisma.proposal.findUnique).toHaveBeenCalledTimes(1);
      expect(current.archivedAt).toBeInstanceOf(Date);
      expect(defaultModelGateway.extract).not.toHaveBeenCalled();
      expect(prisma.workItemVersion.create).not.toHaveBeenCalled();
    });

    it("verifies every inventoried Proposal lifecycle and archive writer acquires the proposal advisory lock", async () => {
      const {
        updateProposal, archiveProposal, submitProposal, returnProposalToDraft,
        reopenProposal, supportReopenResolvedProposals, publishProposal, resolveProposal, deleteProposal,
      } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;
      const proposalId = "p-lock-test";
      const baseProposal = makeProposal(proposalId, { status: "DRAFT", isPrivate: true, archivedAt: null, authorUserId: "u-1" });

      // 1. updateProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, title: "New Title" } as any);
      await updateProposal(actor, { workspaceId: "ws-1", proposalId, title: "New Title", expectedVersion: baseProposal.version });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 2. archiveProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce(baseProposal as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, archivedAt: new Date() } as any);
      await archiveProposal(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 3. submitProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal as any);
      vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "flow-1" } as any);
      vi.mocked(prisma.approvalFlow.update).mockResolvedValueOnce({ id: "flow-1", status: "ACTIVE" } as any);
      await submitProposal(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 4. returnProposalToDraft
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({ ...baseProposal, status: "OPEN" } as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce(baseProposal as any);
      await returnProposalToDraft(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 5. reopenProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({ ...baseProposal, status: "RESOLVED" } as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, status: "OPEN" } as any);
      await reopenProposal(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 6. supportReopenResolvedProposals (batch)
      const supportActor = { kind: "user", user: { id: "u-1", globalRole: "OPERATOR" }, isSupportRepair: true } as any;
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findMany).mockResolvedValueOnce([{ ...baseProposal, id: "p-b", status: "RESOLVED" }, { ...baseProposal, id: "p-a", status: "RESOLVED" }] as any);
      vi.mocked(prisma.proposal.update).mockResolvedValue({ ...baseProposal, status: "OPEN" } as any);
      await supportReopenResolvedProposals(supportActor, { workspaceId: "ws-1", proposalIds: ["p-b", "p-a"], reason: "Fix" });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), "Proposal:p-a");
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), "Proposal:p-b");

      const executeRawCalls = vi.mocked(prisma.$executeRaw).mock.calls;
      const callIndexPA = executeRawCalls.findIndex((call) => call[1] === "Proposal:p-a");
      const callIndexPB = executeRawCalls.findIndex((call) => call[1] === "Proposal:p-b");
      expect(callIndexPA).toBeGreaterThan(-1);
      expect(callIndexPB).toBeGreaterThan(-1);
      expect(callIndexPA).toBeLessThan(callIndexPB);

      const orderPA = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[callIndexPA];
      const orderPB = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[callIndexPB];
      expect(orderPA).toBeLessThan(orderPB);

      // 7. publishProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(baseProposal as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, isPrivate: false } as any);
      await publishProposal(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 8. resolveProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce({ ...baseProposal, status: "OPEN" } as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, status: "RESOLVED" } as any);
      await resolveProposal(actor, { workspaceId: "ws-1", proposalId, outcome: "ADOPTED", decisionMd: "Adopted" });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);

      // 9. deleteProposal
      vi.mocked(prisma.$executeRaw).mockClear();
      vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce(baseProposal as any);
      vi.mocked(prisma.proposal.update).mockResolvedValueOnce({ ...baseProposal, archivedAt: new Date() } as any);
      await deleteProposal(actor, { workspaceId: "ws-1", proposalId });
      expect(prisma.$executeRaw).toHaveBeenCalledWith(expect.anything(), `Proposal:${proposalId}`);
    });

    it("acquires related-action advisory locks in stable id order in linkProposalSourcesAndActions regardless of input order", async () => {
      const { createProposal } = await import("./proposals");
      const actor = { kind: "user", user: { id: "u-1" } } as any;

      vi.mocked(prisma.action.findMany).mockResolvedValueOnce([
        makeAction("action-z", { version: 1 }),
        makeAction("action-a", { version: 1 }),
        makeAction("action-m", { version: 1 }),
      ] as any);
      vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("p-sorted-actions") as any);
      vi.mocked(prisma.action.update).mockResolvedValue({ id: "act", version: 2 } as any);
      vi.mocked(prisma.$executeRaw).mockClear();

      await createProposal(actor, {
        workspaceId: "ws-1",
        title: "Sorted action locks proposal",
        bodyMd: "Body",
        relatedActionIds: ["action-z", "action-a", "action-m"],
      });

      const rawLockCalls = vi.mocked(prisma.$executeRaw).mock.calls
        .map((call) => call[1])
        .filter((entityString): entityString is string => typeof entityString === "string" && entityString.startsWith("Action:"));

      expect(rawLockCalls).toEqual(["Action:action-a", "Action:action-m", "Action:action-z"]);

      const lockCalls = vi.mocked(prisma.$executeRaw).mock.calls;
      const indexA = lockCalls.findIndex((c) => c[1] === "Action:action-a");
      const indexM = lockCalls.findIndex((c) => c[1] === "Action:action-m");
      const indexZ = lockCalls.findIndex((c) => c[1] === "Action:action-z");
      const orderA = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[indexA];
      const orderM = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[indexM];
      const orderZ = vi.mocked(prisma.$executeRaw).mock.invocationCallOrder[indexZ];
      expect(orderA).toBeLessThan(orderM);
      expect(orderM).toBeLessThan(orderZ);
    });
  });
});


describe("proposal lineage integration", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const actor = { kind: "user", user: { id: "u-1" } } as any;

  it("keeps public agent input proof, duplicate scan, policy, authorship and native write on the supplied transaction", async () => {
    const { createProposal } = await import("./proposals");
    const { requireWorkspaceMembership, actorUserIdForWorkspace } = await import("./auth");
    const { isArtifactInputProofReadable, recordArtifactInputLineage } = await import("./source-lineage");
    const txFindMany = vi.fn().mockResolvedValue([]);
    const txCreate = vi.fn().mockResolvedValue(makeProposal("tx-proposal", { title: "Native proposal", isPrivate: false, status: "OPEN" }));
    const txMemberFindFirst = vi.fn(async ({ where }: any) => where.userId ? null : { userId: "system-user" });
    const txPolicyFindUnique = vi.fn().mockResolvedValue({ mode: "CONSENT", decisionWindowHours: 168, requireProposalLink: false });
    const tx = { ...prisma, proposal: { ...prisma.proposal, findMany: txFindMany, create: txCreate },
      member: { ...prisma.member, findFirst: txMemberFindFirst }, approvalPolicy: { findUnique: txPolicyFindUnique } } as any;
    const nativeActor = { kind: "agent", label: "system", authProvider: "bootstrap", workspaceIds: ["ws-1"] } as any;
    const root = { kind: "ExecutionResult", id: "result-1", fingerprint: "a".repeat(64) } as any;
    const result = await createProposal(nativeActor, { workspaceId: "ws-1", title: "Native proposal",
      bodyMd: "Native proposal body", isPrivate: false, summary: "Native summary",
      lineageRoots: [root], duplicateGuard: {} }, tx);
    expect(result.id).toBe("tx-proposal");
    expect(requireWorkspaceMembership).toHaveBeenCalledWith(expect.objectContaining({ tx }));
    expect(isArtifactInputProofReadable).toHaveBeenCalledWith(nativeActor, "ws-1", [root], tx);
    expect(txFindMany).toHaveBeenCalled();
    expect(txPolicyFindUnique).toHaveBeenCalled();
    expect(txCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ authorUserId: "system-user" }) });
    expect(recordArtifactInputLineage).toHaveBeenCalledWith(expect.objectContaining({ tx,
      artifact: { kind: "Proposal", id: "tx-proposal" }, inheritedRoots: [root] }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.proposal.findMany).not.toHaveBeenCalled();
    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(actorUserIdForWorkspace).not.toHaveBeenCalled();
  });

  it("rejects duplicate update in a supplied transaction before lookup or writes", async () => {
    const { createProposal } = await import("./proposals");
    const txFindMany = vi.fn();
    const txCreate = vi.fn();
    const tx = { ...prisma, proposal: { ...prisma.proposal, findMany: txFindMany, create: txCreate } } as any;
    await expect(createProposal(actor, { workspaceId: "ws-1", title: "Duplicate", bodyMd: "Body",
      duplicateGuard: { resolution: "update_existing", targetEntityId: "p-old" } }, tx))
      .rejects.toMatchObject({ code: "DUPLICATE_GUARD_TRANSACTION_UNSUPPORTED" });
    expect(txFindMany).not.toHaveBeenCalled();
    expect(txCreate).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("withholds denied duplicate candidates before any title or snippet reaches the result", async () => {
    const { createProposal } = await import("./proposals");
    const { readableArtifactIds } = await import("./source-lineage");
    const secret = makeProposal("secret-candidate", { title: "Governance update", bodyMd: "Restricted proposal body", updatedAt: new Date(), createdAt: new Date() });
    vi.mocked(prisma.proposal.findMany).mockResolvedValueOnce([secret] as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("new-proposal", { title: "Governance update", bodyMd: "User draft" }) as any);
    vi.mocked(readableArtifactIds).mockImplementation(async (_actor, _workspaceId, kind, rows) => new Set(kind === "Proposal" ? [] : rows.map((row) => row.id)));
    try {
      const result = await createProposal(actor, { workspaceId: "ws-1", title: "Governance update", bodyMd: "User draft", duplicateGuard: {} });
      expect(result.id).toBe("new-proposal");
      expect(JSON.stringify(result)).not.toContain("Restricted proposal body");
      expect(readableArtifactIds).toHaveBeenCalledWith(actor, "ws-1", "Proposal", [secret]);
    } finally {
      vi.mocked(readableArtifactIds).mockImplementation(async (_actor, _workspaceId, _kind, rows) => new Set(rows.map((row) => row.id)));
    }
  });

  it("filters full linked Actions, Tensions and advice requests before exposing nested counts or text", async () => {
    const { getProposal } = await import("./proposals");
    const { readableArtifactIds } = await import("./source-lineage");
    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce({ ...makeProposal("safe"),
      tensions: [{ id: "secret-tension", title: "Hidden tension", bodyMd: "Secret tension body", status: "OPEN" }],
      actions: [{ id: "public-action", title: "Allowed", bodyMd: "Permitted body", status: "OPEN" }],
      adviceProcess: { id: "advice-process", requests: [{ id: "secret-request", status: "OPEN", messageMd: "Secret request body" }] },
    } as any);
    vi.mocked(prisma.tension.findMany).mockResolvedValueOnce([{id: "secret-tension", proposalId: "safe", title: "Hidden tension", bodyMd: "Secret tension body", status: "OPEN"}] as any);
    vi.mocked(prisma.action.findMany).mockResolvedValueOnce([{id: "public-action", proposalId: "safe", title: "Allowed", bodyMd: "Permitted body", status: "OPEN"}] as any);
    vi.mocked(prisma.adviceRequest.findMany).mockResolvedValueOnce([{id: "secret-request", process: {proposalId: "safe"}, status: "OPEN", messageMd: "Secret request body"}] as any);
    vi.mocked(readableArtifactIds).mockImplementation(async (_actor, _workspaceId, kind, rows) => new Set(["Tension", "AdviceRequest"].includes(kind) ? [] : rows.map((row) => row.id)));
    try {
      const result = await getProposal(actor, { workspaceId: "ws-1", proposalId: "safe" });
      expect(result.tensions).toEqual([]);
      expect(result.actions.map((row) => row.id)).toEqual(["public-action"]);
      expect(result.adviceProcess?.requests).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("Secret");
      expect(readableArtifactIds).toHaveBeenCalledWith(actor, "ws-1", "AdviceRequest", [expect.objectContaining({ messageMd: "Secret request body" })]);
    } finally {
      vi.mocked(readableArtifactIds).mockImplementation(async (_actor, _workspaceId, _kind, rows) => new Set(rows.map((row) => row.id)));
    }
  });

  it("rejects an incomplete exact detail after one bounded relation window", async () => {
    const {getProposal} = await import("./proposals");
    const rows = Array.from({length: 5101}, (_, i) => ({id: `r-${String(i).padStart(5, "0")}`, title: `Relation ${i}`, bodyMd: "Full canonical fixture", status: "OPEN"}));
    const page = ({where, take}: any) => Promise.resolve(rows.filter(row => !where.id?.gt || row.id > where.id.gt).slice(0, take));
    vi.mocked(prisma.proposal.findFirst).mockResolvedValueOnce(makeProposal("many-relations") as any);
    const actions = vi.mocked(prisma.action.findMany).mockImplementation(page as typeof prisma.action.findMany);
    const tensions = vi.mocked(prisma.tension.findMany).mockImplementation(page as typeof prisma.tension.findMany);
    const requests = vi.mocked(prisma.adviceRequest.findMany).mockImplementation(page as unknown as typeof prisma.adviceRequest.findMany);
    try {
      await expect(getProposal(actor, {workspaceId: "ws-1", proposalId: "many-relations"})).rejects.toMatchObject({code: "SOURCE_READ_SCAN_LIMIT"});
      for (const mock of [actions, tensions, requests]) expect(mock.mock.calls.at(-1)?.[0]?.take).toBe(200);
    } finally {
      actions.mockResolvedValue([]); tensions.mockResolvedValue([]); requests.mockResolvedValue([]);
    }
  });

  it("records the complete adopted policy receipt atomically from the updated Proposal", async () => {
    const { resolveProposal } = await import("./proposals");
    const { recordArtifactInputLineage, captureImmutableArtifactInputProof } = await import("./source-lineage");
    const outputSnapshot = { kind: "ArtifactInputSnapshot" as const, id: "resolved-proposal-output", fingerprint: "b".repeat(64) };
    vi.mocked(captureImmutableArtifactInputProof).mockImplementationOnce(async (_actor, _workspaceId, roots) => [...roots])
      .mockResolvedValueOnce([outputSnapshot]);
    const before = makeProposal("policy-source", { status: "OPEN", isPrivate: false, publishedAt: new Date() });
    const updated = { ...before, status: "RESOLVED", resolutionOutcome: "ADOPTED", decisionMd: "Adopt it", decidedAt: new Date() };
    const policy = { id: "policy-copy", workspaceId: "ws-1", proposalId: before.id, title: updated.title, bodyMd: updated.bodyMd, circleId: null, acceptedAt: updated.decidedAt };
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(before as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce(updated as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.policyCorpus.upsert).mockResolvedValueOnce(policy as any);
    await resolveProposal(actor, { workspaceId: "ws-1", proposalId: before.id, outcome: "ADOPTED", decisionMd: "Adopt it" });
    expect(recordArtifactInputLineage).toHaveBeenLastCalledWith(expect.objectContaining({ tx: prisma, actor,
      artifact: { kind: "PolicyCorpus", id: policy.id }, content: policy, origin: "DERIVED", inputs: [], inheritedRoots: [outputSnapshot] }));
    expect(vi.mocked(prisma.policyCorpus.upsert).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(recordArtifactInputLineage).mock.invocationCallOrder[1]);
  });

  it("rejects restricted decision evidence before any Proposal or policy write", async () => {
    const { resolveProposal } = await import("./proposals");
    const { captureArtifactInputProof } = await import("./source-lineage");
    const { AppError } = await import("./errors");
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(makeProposal("evidence-source", { status: "OPEN" }) as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce(null);
    vi.mocked(captureArtifactInputProof).mockRejectedValueOnce(new AppError(409, "SOURCE_RESTRICTED", "Evidence revoked"));
    await expect(resolveProposal(actor, { workspaceId: "ws-1", proposalId: "evidence-source", outcome: "ADOPTED", decisionMd: "Adopt it", evidenceDocumentIds: ["finance-evidence"] })).rejects.toMatchObject({ code: "SOURCE_RESTRICTED" });
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.policyCorpus.upsert).not.toHaveBeenCalled();
  });

  it("preserves the exact copied tension before linking and records derived Proposal proof", async () => {
    const { createProposalFromTension } = await import("./proposals");
    const { captureArtifactInputSnapshotProof, recordArtifactInputLineage } = await import("./source-lineage");
    const tension = makeTension("copied-tension", { authorUserId: "u-1", isPrivate: false });
    const root = { kind: "ArtifactInputSnapshot" as const, id: "tension-snapshot", fingerprint: "a".repeat(64) };
    vi.mocked(prisma.tension.findFirst).mockResolvedValueOnce(tension as any);
    vi.mocked(prisma.proposal.create).mockResolvedValueOnce(makeProposal("copied-proposal") as any);
    vi.mocked(prisma.tension.update).mockResolvedValueOnce({ ...tension, proposalId: "copied-proposal", version: 2 } as any);
    vi.mocked(captureArtifactInputSnapshotProof).mockResolvedValueOnce([root]);
    await createProposalFromTension(actor, { workspaceId: "ws-1", sourceTensionId: tension.id });
    expect(recordArtifactInputLineage).toHaveBeenCalledWith(expect.objectContaining({ artifact: { kind: "Proposal", id: "copied-proposal" }, origin: "DERIVED", inheritedRoots: [root], tx: prisma }));
    expect(vi.mocked(captureArtifactInputSnapshotProof).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.tension.update).mock.invocationCallOrder[0]);
  });

  it("preserves reset history and returns only an id when prior decision roots cannot survive clearing", async () => {
    const { returnProposalToDraft } = await import("./proposals");
    const { preserveApprovalFlowHistory } = await import("./approvals");
    const { advanceHumanArtifactInputLineage, invalidateArtifactInputLineage, captureArtifactInputSnapshotProof } = await import("./source-lineage");
    const { AppError } = await import("./errors");
    const before = makeProposal("reset-proposal", { status: "OPEN", isPrivate: false, authorUserId: "u-1", decisionMd: "Old generated outcome" });
    const updated = { ...before, status: "DRAFT", isPrivate: true, decisionMd: null };
    vi.mocked(prisma.policyCorpus.findMany).mockResolvedValueOnce([{ id: "old-policy", workspaceId: "ws-1", proposalId: before.id, title: before.title, bodyMd: before.bodyMd, acceptedAt: new Date() }] as any);
    vi.mocked(prisma.proposal.findUnique).mockResolvedValueOnce(before as any);
    vi.mocked(prisma.proposal.update).mockResolvedValueOnce(updated as any);
    vi.mocked(prisma.approvalFlow.findUnique).mockResolvedValueOnce({ id: "reset-flow", workspaceId: "ws-1" } as any);
    vi.mocked(advanceHumanArtifactInputLineage).mockRejectedValueOnce(new AppError(409, "SOURCE_RESTRICTED", "Old decision input cleared"));
    const result = await returnProposalToDraft(actor, { workspaceId: "ws-1", proposalId: before.id });
    expect(result).toEqual({ id: before.id, contentWithheld: true });
    expect(captureArtifactInputSnapshotProof).toHaveBeenCalledWith(actor, "ws-1", expect.objectContaining({ kind: "Proposal", id: before.id, fingerprint: expect.any(String) }), prisma);
    expect(captureArtifactInputSnapshotProof).toHaveBeenCalledWith(actor, "ws-1", expect.objectContaining({ kind: "PolicyCorpus", id: "old-policy", fingerprint: expect.any(String) }), prisma);
    expect(vi.mocked(captureArtifactInputSnapshotProof).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(prisma.policyCorpus.deleteMany).mock.invocationCallOrder[0]);
    expect(preserveApprovalFlowHistory).toHaveBeenCalledWith(prisma, actor, "ws-1", expect.objectContaining({ id: "reset-flow" }));
    expect(vi.mocked(preserveApprovalFlowHistory).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prisma.approvalDecision.deleteMany).mock.invocationCallOrder[0]);
    expect(invalidateArtifactInputLineage).toHaveBeenLastCalledWith({ tx: prisma, workspaceId: "ws-1", artifact: { kind: "Proposal", id: before.id }, content: updated });
  });
});
