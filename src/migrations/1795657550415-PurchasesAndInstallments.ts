// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES_WITH_UPDATED_AT = ['purchases', 'installments'];

export class PurchasesAndInstallments1795657550415 implements MigrationInterface {
  name = 'PurchasesAndInstallments1795657550415';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "purchases" (
                "id" uuid NOT NULL,
                "customer_id" uuid NOT NULL,
                "merchant_id" uuid NOT NULL,
                "total_cents" bigint NOT NULL,
                "down_payment_cents" bigint NOT NULL,
                "financed_cents" bigint NOT NULL,
                "commission_bps" integer NOT NULL,
                "commission_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "installments_count" smallint NOT NULL,
                "status" character varying(24) NOT NULL,
                "external_reference" character varying(100),
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "ck_purchases_status" CHECK (
                    "status" IN (
                        'PENDING_DOWN_PAYMENT',
                        'ACTIVE',
                        'PAID_OFF',
                        'CANCELLED',
                        'REFUNDED'
                    )
                ),
                CONSTRAINT "ck_purchases_installments_count" CHECK ("installments_count" > 0),
                CONSTRAINT "ck_purchases_commission_range" CHECK (
                    "commission_cents" BETWEEN 0 AND "total_cents"
                ),
                CONSTRAINT "ck_purchases_commission_bps_range" CHECK (
                    "commission_bps" BETWEEN 0 AND 10000
                ),
                CONSTRAINT "ck_purchases_financed" CHECK (
                    "financed_cents" = "total_cents" - "down_payment_cents"
                ),
                CONSTRAINT "ck_purchases_down_payment_range" CHECK (
                    "down_payment_cents" BETWEEN 0 AND "total_cents"
                ),
                CONSTRAINT "ck_purchases_total_positive" CHECK ("total_cents" > 0),
                CONSTRAINT "pk_purchases" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_purchases_merchant_id_id" ON "purchases" ("merchant_id", "id")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_purchases_customer_id_id" ON "purchases" ("customer_id", "id")
        `);
    await queryRunner.query(`
            CREATE TABLE "installments" (
                "id" uuid NOT NULL,
                "purchase_id" uuid NOT NULL,
                "customer_id" uuid NOT NULL,
                "number" smallint NOT NULL,
                "amount_cents" bigint NOT NULL,
                "paid_cents" bigint NOT NULL DEFAULT '0',
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "due_date" date NOT NULL,
                "status" character varying(16) NOT NULL DEFAULT 'PENDING',
                "paid_at" TIMESTAMP WITH TIME ZONE,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_installments_purchase_id_number" UNIQUE ("purchase_id", "number"),
                CONSTRAINT "ck_installments_paid_consistency" CHECK (
                    ("status" = 'PAID') = ("paid_cents" = "amount_cents")
                    AND ("status" = 'PAID') = ("paid_at" IS NOT NULL)
                ),
                CONSTRAINT "ck_installments_status" CHECK (
                    "status" IN ('PENDING', 'PARTIALLY_PAID', 'PAID', 'OVERDUE')
                ),
                CONSTRAINT "ck_installments_paid_range" CHECK (
                    "paid_cents" BETWEEN 0 AND "amount_cents"
                ),
                CONSTRAINT "ck_installments_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_installments_number" CHECK ("number" >= 0),
                CONSTRAINT "pk_installments" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_installments_customer_id_due_date" ON "installments" ("customer_id", "due_date")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_installments_status_due_date" ON "installments" ("status", "due_date")
        `);
    await queryRunner.query(`
            ALTER TABLE "purchases"
            ADD CONSTRAINT "fk_purchases_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "purchases"
            ADD CONSTRAINT "fk_purchases_merchant" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "installments"
            ADD CONSTRAINT "fk_installments_purchase" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "installments"
            ADD CONSTRAINT "fk_installments_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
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
            ALTER TABLE "installments" DROP CONSTRAINT "fk_installments_customer"
        `);
    await queryRunner.query(`
            ALTER TABLE "installments" DROP CONSTRAINT "fk_installments_purchase"
        `);
    await queryRunner.query(`
            ALTER TABLE "purchases" DROP CONSTRAINT "fk_purchases_merchant"
        `);
    await queryRunner.query(`
            ALTER TABLE "purchases" DROP CONSTRAINT "fk_purchases_customer"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_installments_status_due_date"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_installments_customer_id_due_date"
        `);
    await queryRunner.query(`
            DROP TABLE "installments"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_purchases_customer_id_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_purchases_merchant_id_id"
        `);
    await queryRunner.query(`
            DROP TABLE "purchases"
        `);
  }
}
