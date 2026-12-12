-- AlterTable
ALTER TABLE "Member" ADD COLUMN     "practiceEpoch" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PracticeTurn" (
    "workspaceId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "actorMemberId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "step" JSONB NOT NULL,
    "state" JSONB NOT NULL,
    "epochs" JSONB NOT NULL,

    CONSTRAINT "PracticeTurn_pkey" PRIMARY KEY ("workspaceId","caseId","version")
);

-- CreateIndex
CREATE INDEX "PracticeTurn_workspaceId_isCurrent_createdAt_idx" ON "PracticeTurn"("workspaceId", "isCurrent", "createdAt");

-- CreateIndex
CREATE INDEX "PracticeTurn_isCurrent_endsAt_idx" ON "PracticeTurn"("isCurrent", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "PracticeTurn_workspaceId_actorMemberId_requestId_key" ON "PracticeTurn"("workspaceId", "actorMemberId", "requestId");

-- AddForeignKey
ALTER TABLE "PracticeTurn" ADD CONSTRAINT "PracticeTurn_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A case can have only one published head, even when a deadline races a member reply.
CREATE UNIQUE INDEX "PracticeTurn_current" ON "PracticeTurn" ("workspaceId", "caseId") WHERE "isCurrent";

-- This covers membership changes from every writer, including merge and restore.
CREATE FUNCTION "bumpPracticeEpoch"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD."userId", OLD."workspaceId", OLD."role", OLD."kind", OLD."isActive", OLD."mergedIntoMemberId")
     IS DISTINCT FROM
     (NEW."userId", NEW."workspaceId", NEW."role", NEW."kind", NEW."isActive", NEW."mergedIntoMemberId") THEN
    NEW."practiceEpoch" := OLD."practiceEpoch" + 1;
  ELSE
    NEW."practiceEpoch" := OLD."practiceEpoch";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Member_practice_epoch" BEFORE UPDATE ON "Member"
FOR EACH ROW EXECUTE FUNCTION "bumpPracticeEpoch"();
