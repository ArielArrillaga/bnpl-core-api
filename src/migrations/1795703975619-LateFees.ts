// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LateFees1795703975619 implements MigrationInterface {
  name = 'LateFees1795703975619';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "late_fees" (
                "id" uuid NOT NULL,
                "customer_id" uuid NOT NULL,
                "amount_cents" bigint NOT NULL,
                "paid_cents" bigint NOT NULL DEFAULT '0',
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "reason" character varying(200) NOT NULL,
                "status" character varying(16) NOT NULL,
                "triggered_by_installment_id" uuid NOT NULL,
                "charged_on" date NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "paid_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "ck_late_fees_paid_consistency" CHECK (
                    ("status" = 'PAID') = ("paid_cents" = "amount_cents")
                    AND ("status" = 'PAID') = ("paid_at" IS NOT NULL)
                ),
                CONSTRAINT "ck_late_fees_status" CHECK ("status" IN ('PENDING', 'PAID', 'WAIVED')),
                CONSTRAINT "ck_late_fees_paid_range" CHECK (
                    "paid_cents" BETWEEN 0 AND "amount_cents"
                ),
                CONSTRAINT "ck_late_fees_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "pk_late_fees" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_late_fees_customer_id_id" ON "late_fees" ("customer_id", "id")
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "uq_late_fees_customer_id_pending" ON "late_fees" ("customer_id")
            WHERE "status" = 'PENDING'
        `);
    await queryRunner.query(`
            ALTER TABLE "late_fees"
            ADD CONSTRAINT "fk_late_fees_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "late_fees"
            ADD CONSTRAINT "fk_late_fees_triggered_by_installment" FOREIGN KEY ("triggered_by_installment_id") REFERENCES "installments"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "late_fees" DROP CONSTRAINT "fk_late_fees_triggered_by_installment"
        `);
    await queryRunner.query(`
            ALTER TABLE "late_fees" DROP CONSTRAINT "fk_late_fees_customer"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."uq_late_fees_customer_id_pending"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_late_fees_customer_id_id"
        `);
    await queryRunner.query(`
            DROP TABLE "late_fees"
        `);
  }
}
