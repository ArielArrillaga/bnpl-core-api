// `import type`: see InitialSetup for why migrations must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

const LEDGER_TABLES = [
  'ledger_accounts',
  'ledger_transactions',
  'ledger_entries',
];

export class DoubleEntryLedger1795698640120 implements MigrationInterface {
  name = 'DoubleEntryLedger1795698640120';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "ledger_accounts" (
                "id" uuid NOT NULL,
                "code" character varying(100) NOT NULL,
                "type" character varying(16) NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_ledger_accounts_code" UNIQUE ("code"),
                CONSTRAINT "ck_ledger_accounts_type" CHECK (
                    "type" IN ('ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE')
                ),
                CONSTRAINT "pk_ledger_accounts" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "ledger_transactions" (
                "id" uuid NOT NULL,
                "kind" character varying(16) NOT NULL,
                "reference_id" uuid NOT NULL,
                "description" character varying(200) NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
                CONSTRAINT "uq_ledger_transactions_kind_reference_id" UNIQUE ("kind", "reference_id"),
                CONSTRAINT "ck_ledger_transactions_kind" CHECK (
                    "kind" IN (
                        'PURCHASE',
                        'PAYMENT',
                        'SETTLEMENT',
                        'LATE_FEE',
                        'WRITE_OFF',
                        'REVERSAL'
                    )
                ),
                CONSTRAINT "pk_ledger_transactions" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE TABLE "ledger_entries" (
                "id" uuid NOT NULL,
                "transaction_id" uuid NOT NULL,
                "account_id" uuid NOT NULL,
                "direction" character varying(6) NOT NULL,
                "amount_cents" bigint NOT NULL,
                "currency" character(3) NOT NULL DEFAULT 'USD',
                CONSTRAINT "ck_ledger_entries_amount_positive" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_ledger_entries_direction" CHECK ("direction" IN ('DEBIT', 'CREDIT')),
                CONSTRAINT "pk_ledger_entries" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_ledger_entries_account_id" ON "ledger_entries" ("account_id")
        `);
    await queryRunner.query(`
            CREATE INDEX "ix_ledger_entries_transaction_id" ON "ledger_entries" ("transaction_id")
        `);
    await queryRunner.query(`
            ALTER TABLE "ledger_entries"
            ADD CONSTRAINT "fk_ledger_entries_transaction" FOREIGN KEY ("transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);
    await queryRunner.query(`
            ALTER TABLE "ledger_entries"
            ADD CONSTRAINT "fk_ledger_entries_account" FOREIGN KEY ("account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
        `);

    // Double entry, enforced by the database at COMMIT: every transaction
    // has at least two entries, one currency, and debits equal to credits.
    // Deferred, so the entries of a transaction can be inserted one by one.
    await queryRunner.query(`
            CREATE FUNCTION ledger_assert_balanced(txn uuid) RETURNS void
            LANGUAGE plpgsql AS $$
            DECLARE
                entry_count integer;
                currency_count integer;
                debits numeric;
                credits numeric;
            BEGIN
                SELECT count(*),
                       count(DISTINCT currency),
                       COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'DEBIT'), 0),
                       COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'CREDIT'), 0)
                  INTO entry_count, currency_count, debits, credits
                  FROM ledger_entries
                 WHERE transaction_id = txn;
                IF entry_count < 2 OR currency_count <> 1 OR debits <> credits THEN
                    RAISE EXCEPTION
                        'ledger transaction % is unbalanced: % entries, debits %, credits %',
                        txn, entry_count, debits, credits
                        USING ERRCODE = 'check_violation';
                END IF;
            END $$
        `);
    await queryRunner.query(`
            CREATE FUNCTION ledger_transactions_balanced() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                PERFORM ledger_assert_balanced(NEW.id);
                RETURN NULL;
            END $$
        `);
    await queryRunner.query(`
            CREATE FUNCTION ledger_entries_balanced() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                PERFORM ledger_assert_balanced(NEW.transaction_id);
                RETURN NULL;
            END $$
        `);
    await queryRunner.query(`
            CREATE CONSTRAINT TRIGGER ledger_transactions_balanced
            AFTER INSERT ON ledger_transactions
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION ledger_transactions_balanced()
        `);
    await queryRunner.query(`
            CREATE CONSTRAINT TRIGGER ledger_entries_balanced
            AFTER INSERT ON ledger_entries
            DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION ledger_entries_balanced()
        `);

    // Append-only: corrections are reversal postings, never edits.
    await queryRunner.query(`
            CREATE FUNCTION ledger_reject_change() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
                    USING ERRCODE = 'restrict_violation';
            END $$
        `);
    for (const table of LEDGER_TABLES) {
      await queryRunner.query(`
                CREATE TRIGGER ${table}_append_only
                BEFORE UPDATE OR DELETE ON "${table}"
                FOR EACH ROW EXECUTE FUNCTION ledger_reject_change()
            `);
      await queryRunner.query(`
                CREATE TRIGGER ${table}_no_truncate
                BEFORE TRUNCATE ON "${table}"
                FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change()
            `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "ledger_entries" DROP CONSTRAINT "fk_ledger_entries_account"
        `);
    await queryRunner.query(`
            ALTER TABLE "ledger_entries" DROP CONSTRAINT "fk_ledger_entries_transaction"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_ledger_entries_transaction_id"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."ix_ledger_entries_account_id"
        `);
    await queryRunner.query(`
            DROP TABLE "ledger_entries"
        `);
    await queryRunner.query(`
            DROP TABLE "ledger_transactions"
        `);
    await queryRunner.query(`
            DROP TABLE "ledger_accounts"
        `);
    // The triggers went with their tables; the functions remain.
    await queryRunner.query(`DROP FUNCTION ledger_reject_change()`);
    await queryRunner.query(`DROP FUNCTION ledger_entries_balanced()`);
    await queryRunner.query(`DROP FUNCTION ledger_transactions_balanced()`);
    await queryRunner.query(`DROP FUNCTION ledger_assert_balanced(uuid)`);
  }
}
