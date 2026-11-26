// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OutboxAndReconciliation1795714825245 implements MigrationInterface {
  name = 'OutboxAndReconciliation1795714825245';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "reconciliation_runs" (
                "id" uuid NOT NULL,
                "business_date" date NOT NULL,
                "status" character varying(16) NOT NULL,
                "started_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "finished_at" TIMESTAMP WITH TIME ZONE,
                "processor_transactions" integer NOT NULL DEFAULT '0',
                "payments_succeeded" integer NOT NULL DEFAULT '0',
                "matched" integer NOT NULL DEFAULT '0',
                "in_flight" integer NOT NULL DEFAULT '0',
                "discrepancies" integer NOT NULL DEFAULT '0',
                "auto_resolved" integer NOT NULL DEFAULT '0',
                "error" character varying(500),
                CONSTRAINT "ck_reconciliation_runs_finished" CHECK (("status" = 'RUNNING') = ("finished_at" IS NULL)),
                CONSTRAINT "ck_reconciliation_runs_status" CHECK ("status" IN ('RUNNING', 'COMPLETED', 'FAILED')),
                CONSTRAINT "pk_reconciliation_runs" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_reconciliation_runs_business_date" ON "reconciliation_runs" ("business_date")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "uq_reconciliation_runs_business_date_running" ON "reconciliation_runs" ("business_date")
            WHERE "status" = 'RUNNING'
        `);
    await queryRunner.query(`
            CREATE TABLE "reconciliation_items" (
                "id" uuid NOT NULL,
                "run_id" uuid NOT NULL,
                "type" character varying(30) NOT NULL,
                "payment_id" uuid,
                "processor_reference" character varying(64),
                "reference" character varying(64) NOT NULL,
                "details" jsonb NOT NULL,
                "resolved" boolean NOT NULL DEFAULT false,
                "resolution" character varying(30),
                "resolved_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "ck_reconciliation_items_resolved" CHECK (
                    "resolved" = ("resolution" IS NOT NULL)
                    AND "resolved" = ("resolved_at" IS NOT NULL)
                ),
                CONSTRAINT "ck_reconciliation_items_type" CHECK (
                    "type" IN (
                        'MISSING_IN_LEDGER',
                        'MISSING_IN_PROCESSOR',
                        'AMOUNT_MISMATCH',
                        'STATUS_MISMATCH'
                    )
                ),
                CONSTRAINT "pk_reconciliation_items" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_reconciliation_items_payment_id" ON "reconciliation_items" ("payment_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_reconciliation_items_run_id_id" ON "reconciliation_items" ("run_id", "id")
        `);
    await queryRunner.query(`
            CREATE TABLE "processed_events" (
                "consumer" character varying(60) NOT NULL,
                "event_id" uuid NOT NULL,
                "event_type" character varying(60) NOT NULL,
                "processed_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_processed_events" PRIMARY KEY ("consumer", "event_id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "outbox_events" (
                "id" uuid NOT NULL,
                "aggregate_type" character varying(40) NOT NULL,
                "aggregate_id" uuid NOT NULL,
                "event_type" character varying(60) NOT NULL,
                "topic" character varying(100) NOT NULL,
                "payload" jsonb NOT NULL,
                "correlation_id" character varying(64),
                "occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "published_at" TIMESTAMP WITH TIME ZONE,
                "attempts" integer NOT NULL DEFAULT '0',
                "last_error" character varying(500),
                CONSTRAINT "ck_outbox_events_attempts" CHECK ("attempts" >= 0),
                CONSTRAINT "pk_outbox_events" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_outbox_events_pending" ON "outbox_events" ("id")
            WHERE "published_at" IS NULL
        `);
    await queryRunner.query(`
            ALTER TABLE "reconciliation_items"
            ADD CONSTRAINT "fk_reconciliation_items_run" FOREIGN KEY ("run_id") REFERENCES "reconciliation_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "reconciliation_items" DROP CONSTRAINT "fk_reconciliation_items_run"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_outbox_events_pending"
        `);
    await queryRunner.query(`
            DROP TABLE "outbox_events"
        `);
    await queryRunner.query(`
            DROP TABLE "processed_events"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_reconciliation_items_run_id_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_reconciliation_items_payment_id"
        `);
    await queryRunner.query(`
            DROP TABLE "reconciliation_items"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."uq_reconciliation_runs_business_date_running"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_reconciliation_runs_business_date"
        `);
    await queryRunner.query(`
            DROP TABLE "reconciliation_runs"
        `);
  }
}
