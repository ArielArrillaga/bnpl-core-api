// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES_WITH_UPDATED_AT = ['payments'];

export class PaymentsAndSettlements1795701442230 implements MigrationInterface {
  name = 'PaymentsAndSettlements1795701442230';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "processor_transactions" (
                "id" uuid NOT NULL,
                "reference" character varying(64) NOT NULL,
                "amount_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL,
                "status" character varying(16) NOT NULL,
                "decline_code" character varying(40),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_processor_transactions_reference" UNIQUE ("reference"),
                CONSTRAINT "ck_processor_transactions_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_processor_transactions_status" CHECK ("status" IN ('SUCCEEDED', 'DECLINED')),
                CONSTRAINT "pk_processor_transactions" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "payments" (
                "id" uuid NOT NULL,
                "customer_id" uuid NOT NULL,
                "amount_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "status" character varying(16) NOT NULL,
                "attempts" integer NOT NULL DEFAULT '0',
                "next_attempt_at" TIMESTAMP WITH TIME ZONE,
                "processor_reference" character varying(64),
                "failure_code" character varying(40),
                "failure_message" character varying(200),
                "idempotency_key" character varying(255) NOT NULL,
                "succeeded_at" TIMESTAMP WITH TIME ZONE,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_payments_processor_reference" UNIQUE ("processor_reference"),
                CONSTRAINT "uq_payments_customer_id_idempotency_key" UNIQUE ("customer_id", "idempotency_key"),
                CONSTRAINT "ck_payments_succeeded" CHECK (
                    ("status" IN ('SUCCEEDED', 'REVERSED')) = (
                        "succeeded_at" IS NOT NULL
                        AND "processor_reference" IS NOT NULL
                    )
                ),
                CONSTRAINT "ck_payments_schedule" CHECK (
                    (
                        "status" IN ('CREATED', 'PROCESSING', 'REQUIRES_RETRY')
                    ) = ("next_attempt_at" IS NOT NULL)
                ),
                CONSTRAINT "ck_payments_attempts" CHECK ("attempts" >= 0),
                CONSTRAINT "ck_payments_status" CHECK (
                    "status" IN (
                        'CREATED',
                        'PROCESSING',
                        'SUCCEEDED',
                        'FAILED',
                        'REQUIRES_RETRY',
                        'REVERSED'
                    )
                ),
                CONSTRAINT "ck_payments_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "pk_payments" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_payments_customer_id_id" ON "payments" ("customer_id", "id")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_payments_status_next_attempt_at" ON "payments" ("status", "next_attempt_at")
        `);
    await queryRunner.query(`
            CREATE TABLE "payment_allocations" (
                "id" uuid NOT NULL,
                "payment_id" uuid NOT NULL,
                "target_type" character varying(16) NOT NULL,
                "target_id" uuid NOT NULL,
                "amount_cents" bigint NOT NULL,
                CONSTRAINT "uq_payment_allocations_payment_id_target" UNIQUE ("payment_id", "target_type", "target_id"),
                CONSTRAINT "ck_payment_allocations_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_payment_allocations_target_type" CHECK ("target_type" IN ('INSTALLMENT', 'LATE_FEE')),
                CONSTRAINT "pk_payment_allocations" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_payment_allocations_target" ON "payment_allocations" ("target_type", "target_id")
        `);
    await queryRunner.query(`
            CREATE TABLE "merchant_settlements" (
                "id" uuid NOT NULL,
                "merchant_id" uuid NOT NULL,
                "purchase_id" uuid NOT NULL,
                "gross_cents" bigint NOT NULL,
                "commission_cents" bigint NOT NULL,
                "net_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "status" character varying(16) NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "paid_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "uq_merchant_settlements_purchase_id" UNIQUE ("purchase_id"),
                CONSTRAINT "ck_merchant_settlements_paid_at" CHECK (("status" = 'PAID') = ("paid_at" IS NOT NULL)),
                CONSTRAINT "ck_merchant_settlements_status" CHECK ("status" IN ('PENDING', 'PAID', 'FAILED')),
                CONSTRAINT "ck_merchant_settlements_amounts" CHECK (
                    "gross_cents" > 0
                    AND "commission_cents" BETWEEN 0 AND "gross_cents"
                ),
                CONSTRAINT "ck_merchant_settlements_net" CHECK ("net_cents" = "gross_cents" - "commission_cents"),
                CONSTRAINT "pk_merchant_settlements" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_merchant_settlements_status" ON "merchant_settlements" ("status")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_merchant_settlements_merchant_id_id" ON "merchant_settlements" ("merchant_id", "id")
        `);
    await queryRunner.query(`
            ALTER TABLE "payments"
            ADD CONSTRAINT "fk_payments_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "payment_allocations"
            ADD CONSTRAINT "fk_payment_allocations_payment" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "merchant_settlements"
            ADD CONSTRAINT "fk_merchant_settlements_merchant" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "merchant_settlements"
            ADD CONSTRAINT "fk_merchant_settlements_purchase" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    for (const table of TABLES_WITH_UPDATED_AT) {
      await queryRunner.query(`
                CREATE TRIGGER "trg_${table}_set_updated_at"
                BEFORE UPDATE ON "${table}"
                FOR EACH ROW EXECUTE FUNCTION set_updated_at()
            `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES_WITH_UPDATED_AT) {
      await queryRunner.query(
        `DROP TRIGGER IF EXISTS "trg_${table}_set_updated_at" ON "${table}"`,
      );
    }
    await queryRunner.query(`
            ALTER TABLE "merchant_settlements" DROP CONSTRAINT "fk_merchant_settlements_purchase"
        `);
    await queryRunner.query(`
            ALTER TABLE "merchant_settlements" DROP CONSTRAINT "fk_merchant_settlements_merchant"
        `);
    await queryRunner.query(`
            ALTER TABLE "payment_allocations" DROP CONSTRAINT "fk_payment_allocations_payment"
        `);
    await queryRunner.query(`
            ALTER TABLE "payments" DROP CONSTRAINT "fk_payments_customer"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_merchant_settlements_merchant_id_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_merchant_settlements_status"
        `);
    await queryRunner.query(`
            DROP TABLE "merchant_settlements"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_payment_allocations_target"
        `);
    await queryRunner.query(`
            DROP TABLE "payment_allocations"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_payments_status_next_attempt_at"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_payments_customer_id_id"
        `);
    await queryRunner.query(`
            DROP TABLE "payments"
        `);
    await queryRunner.query(`
            DROP TABLE "processor_transactions"
        `);
  }
}
