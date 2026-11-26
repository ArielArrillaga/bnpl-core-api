// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES_WITH_UPDATED_AT = [
  'users',
  'customers',
  'credit_lines',
  'merchants',
];

export class AuthCustomersMerchantsCredit1795651072338 implements MigrationInterface {
  name = 'AuthCustomersMerchantsCredit1795651072338';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "users" (
                "id" uuid NOT NULL,
                "email" character varying(254) NOT NULL,
                "password_hash" character varying(255) NOT NULL,
                "role" character varying(16) NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_users_email" UNIQUE ("email"),
                CONSTRAINT "ck_users_role" CHECK ("role" IN ('CUSTOMER', 'MERCHANT', 'ADMIN')),
                CONSTRAINT "pk_users" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "refresh_tokens" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "family_id" uuid NOT NULL,
                "token_hash" character(64) NOT NULL,
                "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "revoked_at" TIMESTAMP WITH TIME ZONE,
                "replaced_by_id" uuid,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_refresh_tokens_token_hash" UNIQUE ("token_hash"),
                CONSTRAINT "pk_refresh_tokens" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_refresh_tokens_user_id" ON "refresh_tokens" ("user_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_refresh_tokens_family_id" ON "refresh_tokens" ("family_id")
        `);
    await queryRunner.query(`
            CREATE TABLE "customers" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "full_name" character varying(200) NOT NULL,
                "document_number" character varying(32) NOT NULL,
                "status" character varying(16) NOT NULL DEFAULT 'ACTIVE',
                "blocked_reason" character varying(200),
                "blocked_at" TIMESTAMP WITH TIME ZONE,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_customers_document_number" UNIQUE ("document_number"),
                CONSTRAINT "uq_customers_user_id" UNIQUE ("user_id"),
                CONSTRAINT "ck_customers_blocked_at" CHECK (
                    ("status" = 'BLOCKED') = ("blocked_at" IS NOT NULL)
                ),
                CONSTRAINT "ck_customers_status" CHECK ("status" IN ('ACTIVE', 'BLOCKED', 'CLOSED')),
                CONSTRAINT "pk_customers" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "credit_lines" (
                "id" uuid NOT NULL,
                "customer_id" uuid NOT NULL,
                "limit_cents" bigint NOT NULL,
                "available_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "version" integer NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_credit_lines_customer_id" UNIQUE ("customer_id"),
                CONSTRAINT "ck_credit_lines_available_le_limit" CHECK ("available_cents" <= "limit_cents"),
                CONSTRAINT "ck_credit_lines_available_non_negative" CHECK ("available_cents" >= 0),
                CONSTRAINT "ck_credit_lines_limit_non_negative" CHECK ("limit_cents" >= 0),
                CONSTRAINT "pk_credit_lines" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "merchants" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "legal_name" character varying(200) NOT NULL,
                "tax_id" character varying(32) NOT NULL,
                "commission_bps" integer,
                "status" character varying(20) NOT NULL DEFAULT 'PENDING_APPROVAL',
                "approved_at" TIMESTAMP WITH TIME ZONE,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_merchants_tax_id" UNIQUE ("tax_id"),
                CONSTRAINT "uq_merchants_user_id" UNIQUE ("user_id"),
                CONSTRAINT "ck_merchants_commission_required" CHECK (
                    "status" = 'PENDING_APPROVAL'
                    OR (
                        "commission_bps" IS NOT NULL
                        AND "approved_at" IS NOT NULL
                    )
                ),
                CONSTRAINT "ck_merchants_commission_bps_range" CHECK (
                    "commission_bps" IS NULL
                    OR "commission_bps" BETWEEN 0 AND 10000
                ),
                CONSTRAINT "ck_merchants_status" CHECK (
                    "status" IN ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED')
                ),
                CONSTRAINT "pk_merchants" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_merchants_status_created_at" ON "merchants" ("status", "created_at")
        `);
    await queryRunner.query(`
            ALTER TABLE "refresh_tokens"
            ADD CONSTRAINT "fk_refresh_tokens_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "customers"
            ADD CONSTRAINT "fk_customers_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "credit_lines"
            ADD CONSTRAINT "fk_credit_lines_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "merchants"
            ADD CONSTRAINT "fk_merchants_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    // Keep updated_at honest even for writes that bypass the ORM.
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
            ALTER TABLE "merchants" DROP CONSTRAINT "fk_merchants_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "credit_lines" DROP CONSTRAINT "fk_credit_lines_customer"
        `);
    await queryRunner.query(`
            ALTER TABLE "customers" DROP CONSTRAINT "fk_customers_user"
        `);
    await queryRunner.query(`
            ALTER TABLE "refresh_tokens" DROP CONSTRAINT "fk_refresh_tokens_user"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_merchants_status_created_at"
        `);
    await queryRunner.query(`
            DROP TABLE "merchants"
        `);
    await queryRunner.query(`
            DROP TABLE "credit_lines"
        `);
    await queryRunner.query(`
            DROP TABLE "customers"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_refresh_tokens_family_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_refresh_tokens_user_id"
        `);
    await queryRunner.query(`
            DROP TABLE "refresh_tokens"
        `);
    await queryRunner.query(`
            DROP TABLE "users"
        `);
  }
}
