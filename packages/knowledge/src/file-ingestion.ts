import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getSharedStateBackend, logger, prisma } from "@corgtex/shared";
import type { AppActor } from "@corgtex/shared";
import { PDFParse } from "pdf-parse";
import { defaultStorage } from "@corgtex/storage";
import {
  appendEvents,
  checkWorkspaceDuplicateGuard,
  duplicateGuardAuditMeta,
  duplicateGuardContentHash,
  assertTrialStorageCapacity,
  lockAndAssertTrialStorageCapacity,
  lockWorkspaceArchiveArtifact,
  requireWorkspaceMembership,
  AppError,
  getStorageUsageSummary,
  findSourceArticleImpacts,
  isGlobalOperator,
  type DuplicateGuardOptions,
  captureArtifactInputProof,
  isArtifactInputProofReadable,
  mergeArtifactInputProofs,
  captureImmutableArtifactInputProof,
  filterReadableDocuments,
  getDocument,
  preserveUnknownArtifactInputSnapshot,
  readableArtifactIds,
} from "@corgtex/domain";
import { getMcpToolInputRoots } from "../../domain/src/mcp-tool-input-context";
import { finishProducerLineage, prepareProducerLineage, type ProducerLineageParams } from "../../domain/src/producer-lineage";
import { invalidateKnowledgeCache } from "./retrieval";
import mammoth from "mammoth";
import {
  extractPptxText,
  PPTX_MIME_TYPE,
  PptxExtractionError,
} from "./pptx-extraction";

function asRecord(value: Record<string, unknown> | undefined) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

function optionalTrimmed(value: string | undefined | null) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function stringFromRecord(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function sizeFromMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return 0;
  const size = (metadata as Record<string, unknown>).size;
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : 0;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function uploadedContentHash(fileBuffer: Buffer, textContent: string | null, authoritativeContentHash?: string) {
  return authoritativeContentHash
    ?? (textContent?.trim() ? duplicateGuardContentHash(textContent) : null)
    ?? createHash("sha256").update(fileBuffer).digest("hex");
}

type PptxExtractionResult = Awaited<ReturnType<typeof extractPptxText>>;

type CachedPptxExtraction = {
  fileName: string;
  mimeType: string;
  maxExtractBytes: number;
  maxTextLength: number;
  fingerprint: string;
  result: Readonly<PptxExtractionResult>;
};

const pptxExtractionCache = new WeakMap<Buffer, CachedPptxExtraction>();

function clonePptxExtraction(result: Readonly<PptxExtractionResult>): PptxExtractionResult {
  return {
    textContent: result.textContent,
    contentHash: result.contentHash,
    extraction: { ...result.extraction },
  };
}

async function extractPptxTextCached(params: {
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  maxExtractBytes: number;
  maxTextLength: number;
}) {
  const fingerprint = createHash("sha256").update(params.fileBuffer).digest("hex");
  const cached = pptxExtractionCache.get(params.fileBuffer);
  if (
    cached
    && cached.fileName === params.fileName
    && cached.mimeType === params.mimeType
    && cached.maxExtractBytes === params.maxExtractBytes
    && cached.maxTextLength === params.maxTextLength
    && cached.fingerprint === fingerprint
  ) {
    return clonePptxExtraction(cached.result);
  }

  const extracted = await extractPptxText(params.fileBuffer, {
    maxInputBytes: params.maxExtractBytes,
    maxTextLength: params.maxTextLength,
  });
  const frozen = Object.freeze({
    textContent: extracted.textContent,
    contentHash: extracted.contentHash,
    extraction: Object.freeze({ ...extracted.extraction }),
  }) as Readonly<PptxExtractionResult>;
  pptxExtractionCache.set(params.fileBuffer, {
    fileName: params.fileName,
    mimeType: params.mimeType,
    maxExtractBytes: params.maxExtractBytes,
    maxTextLength: params.maxTextLength,
    fingerprint,
    result: frozen,
  });
  return clonePptxExtraction(frozen);
}

function buildBrainSourceContent(params: {
  documentTitle: string;
  fileName: string;
  mimeType: string;
  size: number;
  textContent: string | null;
  extractionSupported: boolean;
  ingestionGuidanceMd?: string;
}) {
  const header = [
    `Uploaded file: ${params.documentTitle}`,
    `File name: ${params.fileName}`,
    `MIME type: ${params.mimeType}`,
    `Size: ${formatFileSize(params.size)}`,
  ];

  const guidance = params.ingestionGuidanceMd
    ? [`User guidance for this upload:`, params.ingestionGuidanceMd]
    : [];

  if (params.textContent?.trim()) {
    return [
      ...header,
      "",
      params.textContent.trim(),
      ...(guidance.length > 0 ? ["", ...guidance] : []),
    ].join("\n");
  }

  const extractionStatus = params.extractionSupported
    ? "Text extraction was attempted, but no readable body text was found."
    : "Text extraction is not available for this file type. The original file is stored and linked; no file body text was parsed.";

  return [
    ...header,
    `Text extraction: ${extractionStatus}`,
    ...(guidance.length > 0 ? ["", ...guidance] : []),
  ].join("\n");
}

async function loadDocumentWithSource(actor: AppActor, workspaceId: string, documentId: string) {
  const document = await getDocument(actor, workspaceId, documentId);

  const source = await prisma.brainSource.findFirst({
    where: {
      workspaceId,
      sourceType: { in: ["DOC", "FILE_UPLOAD"] },
      metadata: { path: ["documentId"], equals: document.id },
    },
  });
  const ids = source ? await readableArtifactIds(actor, workspaceId, "BrainSource", [source]) : new Set<string>();
  return { document, source: source && ids.has(source.id) ? source : null };
}

async function updateDuplicateUploadedDocument(actor: AppActor, params: ProducerLineageParams & {
  workspaceId: string;
  documentId: string;
  documentTitle: string;
  source: string;
  storageKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  textContent: string | null;
  brainSourceContent: string;
  contentHash: string | null;
  ingestionGuidanceMd?: string;
  authorMemberId?: string;
  metadata: Record<string, unknown>;
}) {
  const result = await prisma.$transaction(async (tx) => {
    await lockAndAssertTrialStorageCapacity(tx, params.workspaceId, params.size, {
      replacingDocumentId: params.documentId,
    });
    // Match confirmed removal's source -> document lock order. Discover the
    // source set before locking, then reject changed linkage after both locks.
    const sourceQuery: Prisma.BrainSourceWhereInput = {
      workspaceId: params.workspaceId,
      sourceType: { in: ["DOC", "FILE_UPLOAD"] },
      metadata: { path: ["documentId"], equals: params.documentId },
    };
    const discoveredSources = await tx.brainSource.findMany({ where: sourceQuery, select: { id: true } });
    const sourceBeforeLock = await tx.brainSource.findFirst({ where: { ...sourceQuery, archivedAt: null } });
    const lockedSourceIds = [...new Set([
      ...discoveredSources.map((source) => source.id), ...(sourceBeforeLock ? [sourceBeforeLock.id] : []),
    ])].sort();
    for (const sourceId of lockedSourceIds) {
      await lockWorkspaceArchiveArtifact(tx, "BrainSource", sourceId);
      await tx.$queryRaw`SELECT "id" FROM "BrainSource" WHERE "id" = ${sourceId} AND "workspaceId" = ${params.workspaceId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${params.documentId} AND "workspaceId" = ${params.workspaceId} FOR UPDATE`;
    const existing = await tx.document.findFirst({
      where: { id: params.documentId, workspaceId: params.workspaceId, archivedAt: null },
    });
    if (!existing) throw new AppError(404, "NOT_FOUND", "Document not found.");
    const currentSources = await tx.brainSource.findMany({ where: sourceQuery, select: { id: true } });
    if (currentSources.some((source) => !lockedSourceIds.includes(source.id))) {
      throw new AppError(409, "SOURCE_CHANGED", "Document source links changed. Reload before replacing the file.");
    }
    const existingSource = sourceBeforeLock
      ? await tx.brainSource.findFirst({ where: { id: sourceBeforeLock.id, workspaceId: params.workspaceId, archivedAt: null } })
      : null;
    const articleImpacts = await findSourceArticleImpacts(tx, params.workspaceId, lockedSourceIds);
    if ([...articleImpacts.values()].some((impact) => impact.articles.length > 0)) {
      throw new AppError(409, "DOCUMENT_REPLACEMENT_REVIEW_REQUIRED",
        "Review or archive this document's linked Brain articles before replacing the file.");
    }
    // Updating a file replaces its extracted snapshot as well as its blob.
    // Merging old text would keep superseded content searchable under the new file.
    const priorRoots = await captureImmutableArtifactInputProof(actor, params.workspaceId,
      await captureArtifactInputProof(actor, params.workspaceId, [{ kind: "Document", id: existing.id, snapshot: existing }], tx), tx);
    const incoming = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId, capture: params });
    if (incoming.mode === "UNKNOWN") throw new AppError(409, "UNKNOWN_LINEAGE", "File inputs need a complete producer receipt.");
    const documentReceipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      capture: { lineageRoots: [...priorRoots, ...(incoming.mode === "DERIVED" || incoming.mode === "HUMAN_ORIGINAL" ? incoming.roots : [])] }, copied: true });
    const readableSource = existingSource && (await readableArtifactIds(actor, params.workspaceId, "BrainSource", [existingSource], tx)).has(existingSource.id);
    const priorSourceRoots = readableSource ? await captureImmutableArtifactInputProof(actor, params.workspaceId,
      await captureArtifactInputProof(actor, params.workspaceId, [{ kind: "BrainSource", id: existingSource!.id, snapshot: existingSource! }], tx), tx) : [];
    if (existingSource && !readableSource) await preserveUnknownArtifactInputSnapshot(tx, params.workspaceId, { kind: "BrainSource", id: existingSource.id }, existingSource);
    // Retain every actual pre-replacement field source and its original epoch vector.
    // Both the old Document and copied Source labels remain immutable inputs;
    // the new Document receipt separately binds the newly uploaded bytes.
    const preservedReplacementRoots = mergeArtifactInputProofs(priorRoots, priorSourceRoots);
    if (!await isArtifactInputProofReadable(actor, params.workspaceId, preservedReplacementRoots, tx)) {
      throw new AppError(409, "SOURCE_CHANGED", "Replacement inputs changed before the file revision.");
    }
    const replacementText = params.textContent;
    const replacementSourceContent = params.brainSourceContent;
    const contentHash = params.contentHash;
    const document = await tx.document.update({
      where: { id: existing.id },
      data: {
        title: existing.title || params.documentTitle,
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        textContent: replacementText,
        metadata: {
          ...(typeof existing.metadata === "object" && existing.metadata !== null && !Array.isArray(existing.metadata)
            ? existing.metadata as Record<string, unknown>
            : {}),
          ...params.metadata,
          authorMemberId: params.authorMemberId ?? null,
          requestedTitle: params.documentTitle,
          uploadSource: params.source,
          fileName: params.fileName,
          size: params.size,
          storageKey: params.storageKey,
          ...(params.ingestionGuidanceMd ? { ingestionGuidanceMd: params.ingestionGuidanceMd } : {}),
          ...(contentHash ? { contentHash } : {}),
          duplicateGuardUpdatedAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });

    await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId, artifact: { kind: "Document", id: document.id }, content: document, receipt: documentReceipt });
    const sourceReceipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      capture: { lineageRoots: preservedReplacementRoots }, copied: true, completeCopy: true,
      dependencies: [{ kind: "Document", id: document.id, snapshot: document }] });
    const source = existingSource
      ? await tx.brainSource.update({
        where: { id: existingSource.id },
        data: {
          content: replacementSourceContent,
          title: readableSource ? existingSource.title || params.documentTitle : params.documentTitle,
          channel: readableSource ? existingSource.channel || params.source : params.source,
          ingestionGuidanceMd: params.ingestionGuidanceMd ?? (readableSource ? existingSource.ingestionGuidanceMd : null),
          authorMemberId: params.authorMemberId ?? (readableSource ? existingSource.authorMemberId : null),
          fileStorageKey: params.storageKey,
          fileName: params.fileName,
          fileMimeType: params.mimeType,
          fileSizeBytes: params.size,
          absorbedAt: null,
          metadata: {
            ...(readableSource && typeof existingSource.metadata === "object" && existingSource.metadata !== null && !Array.isArray(existingSource.metadata)
              ? existingSource.metadata as Record<string, unknown>
              : {}),
            documentId: document.id,
            storageKey: params.storageKey,
            fileName: params.fileName,
            mimeType: params.mimeType,
            size: params.size,
            fileContentHash: params.metadata.fileContentHash as string,
            ...(params.metadata.extraction ? { extraction: params.metadata.extraction } : {}),
            ...(contentHash ? { contentHash } : {}),
            duplicateGuardUpdatedAt: new Date().toISOString(),
          } as Prisma.InputJsonValue,
        },
      })
      : await tx.brainSource.create({
        data: {
          workspaceId: params.workspaceId,
          sourceType: "FILE_UPLOAD",
          tier: 2,
          content: replacementSourceContent,
          title: params.documentTitle,
          authorMemberId: params.authorMemberId ?? null,
          channel: params.source,
          ingestionGuidanceMd: params.ingestionGuidanceMd ?? null,
          fileStorageKey: params.storageKey,
          fileName: params.fileName,
          fileMimeType: params.mimeType,
          fileSizeBytes: params.size,
          metadata: {
            documentId: document.id,
            storageKey: params.storageKey,
            fileContentHash: params.metadata.fileContentHash as string,
            ...(params.metadata.extraction ? { extraction: params.metadata.extraction } : {}),
            ...(contentHash ? { contentHash } : {}),
          } as Prisma.InputJsonValue,
        },
      });

    await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId, artifact: { kind: "BrainSource", id: source.id }, content: source, receipt: sourceReceipt });
    await tx.knowledgeChunk.deleteMany({
      where: {
        workspaceId: params.workspaceId,
        sourceType: "DOCUMENT", sourceId: document.id,
      },
    });
    if (getSharedStateBackend() === "postgres") await invalidateKnowledgeCache(params.workspaceId, tx);

    await tx.auditLog.create({
      data: {
        workspaceId: params.workspaceId,
        actorUserId: actor.kind === "user" ? actor.user.id : null,
        action: "document.updated",
        entityType: "Document",
        entityId: document.id,
        meta: { reason: "duplicate_guard_file_update" },
      },
    });

    await appendEvents(tx, [
      {
        workspaceId: params.workspaceId,
        type: "document.updated",
        aggregateType: "Document",
        aggregateId: document.id,
        payload: { documentId: document.id, title: document.title, source: document.source },
      },
      {
        workspaceId: params.workspaceId,
        type: "brain-source.created",
        aggregateType: "BrainSource",
        aggregateId: source.id,
        payload: { sourceId: source.id },
      },

    ]);

    return { document, source: (await readableArtifactIds(actor, params.workspaceId, "BrainSource", [source], tx)).has(source.id) ? source : null };
  }, { maxWait: 5_000, timeout: 60_000 });
  // Redis/local cache invalidation cannot share the database transaction. A
  // live chunk check at retrieval still rejects any old cached search result.
  try {
    await invalidateKnowledgeCache(params.workspaceId);
  } catch (error) {
    logger.warn("Knowledge cache invalidation failed after file replacement", {
      workspaceId: params.workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return result;
}

async function extractPdfText(fileBuffer: Buffer) {
  const parser = new PDFParse({ data: fileBuffer });
  try {
    const parsed = await parser.getText();
    return parsed.text.trim();
  } finally {
    await parser.destroy();
  }
}

export async function extractTextFromFileBuffer(params: {
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  maxExtractBytes?: number;
  maxTextLength?: number;
}) {
  const fileName = params.fileName.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "upload.bin";
  const lowerName = fileName.toLowerCase();
  const size = params.fileBuffer.byteLength;
  const maxExtractBytes = params.maxExtractBytes ?? 25 * 1024 * 1024;
  const maxTextLength = params.maxTextLength ?? 100000;
  let textContent: string | null = null;
  let supported = false;
  let truncated = false;
  let extraction: Record<string, unknown> | undefined;
  let contentHash: string | undefined;

  const mimeType = params.mimeType.split(";")[0]?.trim().toLowerCase() || "";
  const isPptxName = lowerName.endsWith(".pptx");
  const isPptxMime = mimeType === PPTX_MIME_TYPE;
  const isGenericMime = !mimeType || mimeType === "application/octet-stream";
  const isZipContainerMime = mimeType === "application/zip" || mimeType === "application/x-zip-compressed";
  const isSniffablePptxMime = isGenericMime || isZipContainerMime;
  const hasNamedExtension = /\.[^./]+$/.test(lowerName);
  if ((isPptxName && !isSniffablePptxMime && !isPptxMime) || (isPptxMime && hasNamedExtension && !isPptxName)) {
    throw new AppError(422, "PPTX_FILE_TYPE_MISMATCH", "The presentation filename and content type do not match.");
  }
  const looksLikeZip = params.fileBuffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const shouldTryPptx = isPptxName || isPptxMime || (isGenericMime && looksLikeZip);
  if (shouldTryPptx) {
    try {
      const result = await extractPptxTextCached({
        fileBuffer: params.fileBuffer,
        fileName,
        mimeType,
        maxExtractBytes,
        maxTextLength,
      });
      textContent = result.textContent;
      supported = true;
      truncated = result.extraction.truncated;
      extraction = result.extraction;
      contentHash = result.contentHash;
    } catch (error) {
      if (error instanceof PptxExtractionError && error.code === "NOT_PPTX" && !isPptxName && !isPptxMime) {
        // Generic binary ZIP uploads remain unsupported unless package validation proves PPTX.
      } else if (error instanceof PptxExtractionError) {
        const status = error.code === "FILE_TOO_LARGE" || error.code === "EXTRACTION_LIMIT_EXCEEDED"
          ? 413
          : error.code === "EXTRACTION_BUSY" || error.code === "EXTRACTION_FAILED"
            ? 503
            : 422;
        throw new AppError(status, `PPTX_${error.code}`, error.message);
      } else {
        throw new AppError(422, "PPTX_EXTRACTION_FAILED", "Presentation text extraction could not be completed safely.");
      }
    }
  }

  if (!supported && size <= maxExtractBytes) {
    try {
      if (
        params.mimeType.startsWith("text/")
        || lowerName.endsWith(".txt")
        || lowerName.endsWith(".md")
        || lowerName.endsWith(".csv")
        || lowerName.endsWith(".json")
      ) {
        supported = true;
        textContent = params.fileBuffer.toString("utf-8").trim();
      } else if (params.mimeType === "application/pdf" || lowerName.endsWith(".pdf")) {
        supported = true;
        textContent = await extractPdfText(params.fileBuffer);
      } else if (
        params.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        || lowerName.endsWith(".docx")
      ) {
        supported = true;
        const result = await mammoth.extractRawText({ buffer: params.fileBuffer });
        textContent = result.value.trim();
      }
    } catch (error) {
      console.warn("Failed to extract text from file", { fileName, error });
      textContent = null;
    }
  }

  if (textContent && textContent.length > maxTextLength) {
    textContent = `${textContent.slice(0, maxTextLength)}\n...[truncated]`;
    truncated = true;
  }

  return {
    textContent,
    supported,
    truncated,
    size,
    fileName,
    contentHash,
    extraction: extraction ?? {
      supported,
      hasTextContent: Boolean(textContent?.trim()),
      truncated,
    },
  };
}

export async function ingestFile(actor: AppActor, params: ProducerLineageParams & {
  workspaceId: string;
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  uploadSource?: string;
  authorMemberId?: string;
  documentTitle?: string;
  documentMetadata?: Record<string, unknown>;
  ingestionGuidanceMd?: string;
  duplicateGuard?: DuplicateGuardOptions | null;
}, attach?: (tx: Prisma.TransactionClient, insert: () => Promise<string>) => Promise<void>) {
  if (attach && params.duplicateGuard) {
    throw new AppError(400, "INVALID_INPUT", "An atomic attachment requires a new upload.");
  }
  params = { ...params, documentMetadata: params.documentMetadata ? structuredClone(params.documentMetadata) : undefined,
    lineageInputs: params.lineageInputs?.map(input => ({ ...input })), lineageRoots: params.lineageRoots?.map(root => ({ ...root })) };
  const membership = await requireWorkspaceMembership({
    actor,
    workspaceId: params.workspaceId,
  });

  // The parser and persisted blob must consume the same native bytes even if the caller mutates its buffer.
  const fileBuffer = Buffer.from(params.fileBuffer);
  const submissionRoots = getMcpToolInputRoots(actor, params.workspaceId);
  if (actor.kind !== "user" && !params.lineageRoots?.length && !submissionRoots.length) throw new AppError(409, "UNKNOWN_LINEAGE", "File inputs need a complete producer receipt.");
  const incomingRoots = mergeArtifactInputProofs(params.lineageRoots ?? [], submissionRoots,
    params.lineageInputs?.length ? await captureArtifactInputProof(actor, params.workspaceId, params.lineageInputs) : []);
  params = { ...params, lineageRoots: incomingRoots.map(root => ({ ...root })) };
  if (incomingRoots.length && !await isArtifactInputProofReadable(actor, params.workspaceId, incomingRoots)) {
    throw new AppError(409, "SOURCE_CHANGED", "File inputs changed before upload.");
  }
  const authorMemberId = params.authorMemberId || (actor.kind === "user" && !isGlobalOperator(actor) ? membership?.id : undefined);
  const fileName = params.fileName.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "upload.bin";
  const source = params.uploadSource?.trim() || "upload";
  const documentTitle = params.documentTitle?.trim() || fileName;
  const ingestionGuidanceMd = optionalTrimmed(params.ingestionGuidanceMd);
  const size = fileBuffer.byteLength;
  const documentMetadata = asRecord(params.documentMetadata) ?? {};
  const sourceUrl = stringFromRecord(documentMetadata, "sourceUrl")
    ?? stringFromRecord(documentMetadata, "url")
    ?? stringFromRecord(documentMetadata, "externalUrl");

  // 0. Safety check: Prevent exceeding the 10GB free tier
  const usage = await getStorageUsageSummary(actor, params.workspaceId);
  if (usage.isOverLimit) {
    throw new AppError(403, "STORAGE_LIMIT_EXCEEDED", `Workspace storage exceeds the boundary maximum allowance. File ingestion is frozen.`);
  }

  // 1. Extract text before writing the blob so duplicate stops do not create orphaned storage.
  const { textContent, supported, extraction, contentHash: authoritativeContentHash } = await extractTextFromFileBuffer({
    fileBuffer,
    fileName,
    mimeType: params.mimeType,
  });
  const brainSourceContent = buildBrainSourceContent({
    documentTitle,
    fileName,
    mimeType: params.mimeType,
    size,
    textContent,
    extractionSupported: supported,
    ingestionGuidanceMd,
  });
  const contentHash = uploadedContentHash(fileBuffer, textContent, authoritativeContentHash);
  const duplicateDecision = await checkWorkspaceDuplicateGuard({
    workspaceId: params.workspaceId,
    entityType: "Document",
    title: documentTitle,
    body: textContent ?? brainSourceContent,
    content: textContent ?? brainSourceContent,
    source,
    sourceUrl,
    contentHash,
  }, params.duplicateGuard, undefined, rows => filterReadableDocuments(actor, params.workspaceId, rows));
  if (duplicateDecision?.resolution === "use_existing") {
    return loadDocumentWithSource(actor, params.workspaceId, duplicateDecision.match.entityId);
  }
  if (duplicateDecision?.resolution === "update_existing") {
    const existing = await prisma.document.findFirst({
      where: {
        id: duplicateDecision.match.entityId,
        workspaceId: params.workspaceId,
        archivedAt: null,
      },
      select: { metadata: true },
    });
    if (!existing) {
      throw new AppError(404, "NOT_FOUND", "Document not found.");
    }
    await assertTrialStorageCapacity(
      params.workspaceId,
      Math.max(0, size - sizeFromMetadata(existing.metadata)),
    );
    const storageKey = `workspaces/${params.workspaceId}/uploads/${randomUUID()}/${fileName}`;
    await defaultStorage.put(storageKey, fileBuffer, { contentType: params.mimeType });
    try {
      return await updateDuplicateUploadedDocument(actor, {
        workspaceId: params.workspaceId,
        lineageInputs: params.lineageInputs, lineageRoots: params.lineageRoots,
        documentId: duplicateDecision.match.entityId,
        documentTitle,
        source,
        storageKey,
        fileName,
        mimeType: params.mimeType,
        size,
        textContent,
        brainSourceContent,
        contentHash,
        ingestionGuidanceMd,
        authorMemberId,
        metadata: {
          ...documentMetadata,
          fileContentHash: createHash("sha256").update(fileBuffer).digest("hex"),
          extraction,
        },
      });
    } catch (error) {
      await defaultStorage.delete(storageKey).catch(() => undefined);
      throw error;
    }
  }

  await assertTrialStorageCapacity(params.workspaceId, size);

  // 2. Upload to Blob Storage
  const storageKey = `workspaces/${params.workspaceId}/uploads/${randomUUID()}/${fileName}`;
  await defaultStorage.put(storageKey, fileBuffer, { contentType: params.mimeType });

  try {
    const persist = async (tx: Prisma.TransactionClient) => {
      // 3. Create Document mapping
      const documentReceipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId, capture: params });
      if (documentReceipt.mode === "UNKNOWN") throw new AppError(409, "UNKNOWN_LINEAGE", "File inputs need a complete producer receipt.");
      const document = await tx.document.create({
        data: {
          workspaceId: params.workspaceId,
          title: documentTitle,
          source,
          storageKey,
          mimeType: params.mimeType,
          textContent,
          metadata: {
            ...documentMetadata,
            authorMemberId: authorMemberId ?? null,
            fileContentHash: createHash("sha256").update(fileBuffer).digest("hex"),
            requestedTitle: documentTitle,
            uploadSource: source,
            fileName,
            size,
            ...(contentHash ? { contentHash } : {}),
            ...(ingestionGuidanceMd ? { ingestionGuidanceMd } : {}),
            extraction,
          } as Prisma.InputJsonValue,
        },
      });

      await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId, artifact: { kind: "Document", id: document.id }, content: document, receipt: documentReceipt });
      await tx.auditLog.create({
        data: {
          workspaceId: params.workspaceId,
          actorUserId: actor.kind === "user" ? actor.user.id : null,
          action: "document.created",
          entityType: "Document",
          entityId: document.id,
          meta: { source, storageKey, ...duplicateGuardAuditMeta(duplicateDecision) },
        },
      });

      await appendEvents(tx, [
        {
          workspaceId: params.workspaceId,
          type: "document.created",
          aggregateType: "Document",
          aggregateId: document.id,
          payload: { documentId: document.id, title: document.title, source: document.source },
        },
      ]);

      // 4. Ingest to Brain. Non-extractable files get a metadata stub instead of body text.
      const sourceReceipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId, copied: true, completeCopy: true,
        dependencies: [{ kind: "Document", id: document.id, snapshot: document }] });
      const brainSource = await tx.brainSource.create({
        data: {
          workspaceId: params.workspaceId,
          sourceType: "FILE_UPLOAD",
          tier: 2,
          content: brainSourceContent,
          title: documentTitle,
          authorMemberId: authorMemberId || null,
          channel: source,
          ingestionGuidanceMd: ingestionGuidanceMd ?? null,
          fileStorageKey: storageKey,
          fileName,
          fileMimeType: params.mimeType,
          fileSizeBytes: size,
          metadata: {
            documentId: document.id,
            fileContentHash: createHash("sha256").update(fileBuffer).digest("hex"),
            ...(contentHash ? { contentHash } : {}),
            extraction,
          } as Prisma.InputJsonValue,
        },
      });

      await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId, artifact: { kind: "BrainSource", id: brainSource.id }, content: brainSource, receipt: sourceReceipt });
      await tx.auditLog.create({
        data: {
          workspaceId: params.workspaceId,
          actorUserId: actor.kind === "user" ? actor.user.id : null,
          action: "brain-source.created",
          entityType: "BrainSource",
          entityId: brainSource.id,
          meta: {
            sourceType: brainSource.sourceType,
            tier: brainSource.tier,
            hasIngestionGuidance: Boolean(ingestionGuidanceMd),
            hasExtractedText: Boolean(textContent?.trim()),
            extractionSupported: supported,
          },
        },
      });

      await appendEvents(tx, [
        {
          workspaceId: params.workspaceId,
          type: "brain-source.created",
          aggregateType: "BrainSource",
          aggregateId: brainSource.id,
          payload: { sourceId: brainSource.id },
        },
      ]);

      return { document, source: brainSource };
    };
    return await prisma.$transaction(async tx => {
      await lockAndAssertTrialStorageCapacity(tx, params.workspaceId, size);
      if (!attach) return persist(tx);
      // Let the parent acquire its locks and check the observed revisions
      // before inserting either record. A conflict rolls back both and
      // follows the same unique-blob cleanup path as any failed ingestion.
      let saved: Awaited<ReturnType<typeof persist>> | undefined;
      await attach(tx, async () => {
        saved = await persist(tx);
        return saved.document.id;
      });
      if (!saved) throw new AppError(409, "INVALID_STATE", "Upload was not attached.");
      return saved;
    });
  } catch (error) {
    await defaultStorage.delete(storageKey).catch(() => undefined);
    throw error;
  }
}
