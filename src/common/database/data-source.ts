import { DataSource } from 'typeorm';
import { envSchema } from '../../config/env.schema.js';
import { buildDataSourceOptions } from './data-source-options.js';

// Entry point for the TypeORM CLI only (migration:generate / run / revert).
const { DATABASE_URL } = envSchema
  .pick({ DATABASE_URL: true })
  .parse(process.env);

export default new DataSource(buildDataSourceOptions(DATABASE_URL));
