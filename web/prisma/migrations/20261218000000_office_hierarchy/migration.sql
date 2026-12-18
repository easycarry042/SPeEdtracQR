-- Staff hierarchy inside each office, for internal requests. Each office may
-- define ranks (Section Chief, Division Chief…); a rank marked
-- `reviews_internal` is a review level an internal request climbs at that
-- office — reviewed, recommended and e-signed — before the office decides.
-- The Head of Department may decide at any point; the levels still unsigned are
-- then recorded as bypassed. Additive only: an office with no ranks works
-- exactly as before.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "department_rank_id" BIGINT;

-- CreateTable
CREATE TABLE "department_ranks" (
    "id" BIGSERIAL NOT NULL,
    "department_id" BIGINT NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "level" SMALLINT NOT NULL,
    "reviews_internal" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(0),
    "updated_at" TIMESTAMP(0),

    CONSTRAINT "department_ranks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "request_step_reviews" (
    "id" BIGSERIAL NOT NULL,
    "request_step_id" BIGINT NOT NULL,
    "rank_id" BIGINT,
    "rank_title" VARCHAR(100) NOT NULL,
    "level" SMALLINT NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "recommendation" VARCHAR(20),
    "remarks" VARCHAR(500),
    "signature_path" VARCHAR(255),
    "reviewer_id" BIGINT,
    "acted_at" TIMESTAMP(0),
    "created_at" TIMESTAMP(0),
    "updated_at" TIMESTAMP(0),

    CONSTRAINT "request_step_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "department_ranks_department_id_level_index" ON "department_ranks"("department_id", "level");

-- CreateIndex
CREATE INDEX "request_step_reviews_reviewer_id_index" ON "request_step_reviews"("reviewer_id");

-- CreateIndex
CREATE UNIQUE INDEX "request_step_reviews_step_rank_unique" ON "request_step_reviews"("request_step_id", "rank_id");

-- CreateIndex
CREATE INDEX "users_department_rank_id_index" ON "users"("department_rank_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_department_rank_id_foreign" FOREIGN KEY ("department_rank_id") REFERENCES "department_ranks"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "department_ranks" ADD CONSTRAINT "department_ranks_department_id_foreign" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "request_step_reviews" ADD CONSTRAINT "request_step_reviews_request_step_id_foreign" FOREIGN KEY ("request_step_id") REFERENCES "request_steps"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "request_step_reviews" ADD CONSTRAINT "request_step_reviews_rank_id_foreign" FOREIGN KEY ("rank_id") REFERENCES "department_ranks"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "request_step_reviews" ADD CONSTRAINT "request_step_reviews_reviewer_id_foreign" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;


-- Shut out of the Data API like every other table.
ALTER TABLE "department_ranks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "request_step_reviews" ENABLE ROW LEVEL SECURITY;
