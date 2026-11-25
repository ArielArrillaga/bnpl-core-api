import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MIGRATIONS_TABLE } from '../../common/database/data-source-options.js';

/**
 * Down while the database is behind the code: an instance must not take
 * traffic until the release step has applied every migration it ships with.
 */
@Injectable()
export class MigrationsHealthIndicator {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async isUpToDate(key: string) {
    const indicator = this.indicators.check(key);
    const pending = await this.pendingMigrations();

    return pending.length === 0 ? indicator.up() : indicator.down({ pending });
  }

  private async pendingMigrations(): Promise<string[]> {
    const [{ exists }]: { exists: boolean }[] = await this.dataSource.query(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [MIGRATIONS_TABLE],
    );
    const executed = new Set<string>();

    if (exists) {
      const rows: { name: string }[] = await this.dataSource.query(
        `SELECT name FROM "${MIGRATIONS_TABLE}"`,
      );
      for (const row of rows) executed.add(row.name);
    }

    return this.dataSource.migrations
      .map((migration) => migration.name ?? migration.constructor.name)
      .filter((name) => !executed.has(name));
  }
}
