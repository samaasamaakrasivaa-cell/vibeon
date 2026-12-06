CREATE TABLE "CheckpointTemplate" (
    "id" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CheckpointTemplate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CheckpointTemplate_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "TeacherProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "CheckpointTemplate_teacherId_createdAt_idx" ON "CheckpointTemplate"("teacherId", "createdAt");
