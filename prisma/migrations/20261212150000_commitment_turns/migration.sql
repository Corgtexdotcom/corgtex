-- CreateEnum
CREATE TYPE "CommitmentKind" AS ENUM ('OFFER', 'COUNTER', 'ACCEPT', 'DECLINE', 'WITHDRAW');

-- CreateTable
CREATE TABLE "CommitmentTurn" (
    "workspaceId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "requestId" TEXT NOT NULL,
    "actorMemberId" TEXT NOT NULL,
    "ownerMemberId" TEXT NOT NULL,
    "partnerMemberId" TEXT NOT NULL,
    "kind" "CommitmentKind" NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "terms" VARCHAR(2000) NOT NULL,
    "actionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommitmentTurn_pkey" PRIMARY KEY ("workspaceId","threadId","version")
);

-- CreateIndex
CREATE INDEX "CommitmentTurn_workspaceId_ownerMemberId_createdAt_idx" ON "CommitmentTurn"("workspaceId", "ownerMemberId", "createdAt");

-- CreateIndex
CREATE INDEX "CommitmentTurn_workspaceId_partnerMemberId_createdAt_idx" ON "CommitmentTurn"("workspaceId", "partnerMemberId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommitmentTurn_workspaceId_actorMemberId_requestId_key" ON "CommitmentTurn"("workspaceId", "actorMemberId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "CommitmentTurn_workspaceId_actionId_key" ON "CommitmentTurn"("workspaceId", "actionId");

-- AddForeignKey
ALTER TABLE "CommitmentTurn" ADD CONSTRAINT "CommitmentTurn_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
