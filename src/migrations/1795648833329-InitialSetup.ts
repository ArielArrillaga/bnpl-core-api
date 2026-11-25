// `import type`: migrations may be loaded by Node's native TypeScript support
// in tests, which erases types and must not import interfaces at runtime.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSetup1795648833329 implements MigrationInterface {
  name = 'InitialSetup1795648833329';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Business timestamps are timestamptz in UTC; make the session default UTC
    // too, whatever the server's configuration.
    await queryRunner.query(`
      DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
      END $$;
    `);

    // Shared trigger function: tables attach it to keep updated_at honest even
    // for writes that bypass the ORM.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at = now();
        RETURN NEW;
      END;
      $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP FUNCTION IF EXISTS set_updated_at();`);
    await queryRunner.query(`
      DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I RESET timezone', current_database());
      END $$;
    `);
  }
}
