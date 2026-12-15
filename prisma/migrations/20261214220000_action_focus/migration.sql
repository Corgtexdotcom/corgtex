CREATE TYPE "FocusPlacement" AS ENUM ('PRIORITY', 'REMIND', 'BACKLOG');

CREATE TABLE "ActionFocus" (
    "workspaceId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "memberEpoch" INTEGER NOT NULL,
    "actionVersion" INTEGER NOT NULL,
    "actionUpdatedAt" TIMESTAMP(3) NOT NULL,
    "placement" "FocusPlacement" NOT NULL,
    "remindAt" TIMESTAMP(3),

    CONSTRAINT "ActionFocus_pkey" PRIMARY KEY ("workspaceId", "memberId", "actionId"),
    CONSTRAINT "ActionFocus_reminder" CHECK (("placement" = 'REMIND') = ("remindAt" IS NOT NULL)),
    CONSTRAINT "ActionFocus_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ActionFocus_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ActionFocus_actionId_workspaceId_fkey" FOREIGN KEY ("actionId", "workspaceId") REFERENCES "Action"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ActionFocus_actionId_idx" ON "ActionFocus"("actionId");
