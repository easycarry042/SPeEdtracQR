-- Screening for the public request form: emailed codes, and the "Incoming /
-- Unverified" holding area. Additive only; existing requests are untouched.

-- AlterTable
ALTER TABLE "documents" ADD COLUMN "quarantined_at" TIMESTAMP(0);
ALTER TABLE "documents" ADD COLUMN "quarantine_reason" VARCHAR(255);

-- CreateIndex
CREATE INDEX "documents_quarantined_at_index" ON "documents"("quarantined_at");

-- CreateTable
CREATE TABLE "email_verifications" (
    "id" VARCHAR(36) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "code_hash" VARCHAR(64) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),

    CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_verifications_expires_at_index" ON "email_verifications"("expires_at");

-- Shut out of the Data API like every other table.
ALTER TABLE "email_verifications" ENABLE ROW LEVEL SECURITY;
