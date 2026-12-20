-- CreateTable
CREATE TABLE "WorldInboxEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "senderEpoch" INTEGER NOT NULL,
    "recipientId" TEXT NOT NULL,
    "recipientEpoch" INTEGER NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "offerId" TEXT,
    "actionId" TEXT,
    "actionVersion" INTEGER,
    "actionUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorldInboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorldFlow" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "createdByMemberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorldFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorldBatch" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" JSONB NOT NULL,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorldBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorldFlowEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "actorMemberId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "batchId" TEXT,
    "version" INTEGER NOT NULL,
    "command" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorldFlowEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorldInboxEvent_workspaceId_senderId_createdAt_idx" ON "WorldInboxEvent"("workspaceId", "senderId", "createdAt");

-- CreateIndex
CREATE INDEX "WorldInboxEvent_workspaceId_recipientId_createdAt_idx" ON "WorldInboxEvent"("workspaceId", "recipientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorldInboxEvent_workspaceId_senderId_requestId_key" ON "WorldInboxEvent"("workspaceId", "senderId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "WorldInboxEvent_workspaceId_offerId_key" ON "WorldInboxEvent"("workspaceId", "offerId");

-- CreateIndex
CREATE INDEX "WorldFlow_workspaceId_createdAt_idx" ON "WorldFlow"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorldFlow_id_workspaceId_key" ON "WorldFlow"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "WorldBatch_workspaceId_closed_updatedAt_idx" ON "WorldBatch"("workspaceId", "closed", "updatedAt");

-- CreateIndex
CREATE INDEX "WorldBatch_flowId_workspaceId_idx" ON "WorldBatch"("flowId", "workspaceId");

-- CreateIndex
CREATE INDEX "WorldFlowEvent_workspaceId_batchId_version_idx" ON "WorldFlowEvent"("workspaceId", "batchId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "WorldFlowEvent_workspaceId_requestId_key" ON "WorldFlowEvent"("workspaceId", "requestId");

-- AddForeignKey
ALTER TABLE "WorldInboxEvent" ADD CONSTRAINT "WorldInboxEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorldFlow" ADD CONSTRAINT "WorldFlow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorldBatch" ADD CONSTRAINT "WorldBatch_flowId_workspaceId_fkey" FOREIGN KEY ("flowId", "workspaceId") REFERENCES "WorldFlow"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorldFlowEvent" ADD CONSTRAINT "WorldFlowEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
