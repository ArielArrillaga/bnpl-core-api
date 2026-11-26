// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class IdempotencyKeys1795693589468 implements MigrationInterface {
  name = 'IdempotencyKeys1795693589468';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "idempotency_keys" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "scope" character varying(100) NOT NULL,
                "key" character varying(255) NOT NULL,
                "request_hash" character(64) NOT NULL,
                "status" character varying(16) NOT NULL,
                "response_status" integer,
                "response_body" jsonb,
                "lease_id" uuid NOT NULL,
                "locked_until" TIMESTAMP WITH TIME ZONE,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "uq_idempotency_keys_user_id_scope_key" UNIQUE ("user_id", "scope", "key"),
                CONSTRAINT "ck_idempotency_keys_request_hash" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
                CONSTRAINT "ck_idempotency_keys_state" CHECK (
                    ("status" = 'IN_PROGRESS') = ("locked_until" IS NOT NULL)
                    AND ("status" = 'COMPLETED') = ("response_status" IS NOT NULL)
                ),
                CONSTRAINT "ck_idempotency_keys_status" CHECK ("status" IN ('IN_PROGRESS', 'COMPLETED')),
                CONSTRAINT "pk_idempotency_keys" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            ALTER TABLE "idempotency_keys"
            ADD CONSTRAINT "fk_idempotency_keys_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "idempotency_keys" DROP CONSTRAINT "fk_idempotency_keys_user"
        `);
    await queryRunner.query(`
            DROP TABLE "idempotency_keys"
        `);
  }
}
