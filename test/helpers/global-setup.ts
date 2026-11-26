import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

export const POSTGRES_IMAGE = 'postgres:17-alpine';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Superuser URI of the shared container; each test file creates its own database. */
    postgresAdminUri: string;
  }
}

/** One PostgreSQL 17 container for the whole run: starting one per file is the slow part. */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  project.provide('postgresAdminUri', container.getConnectionUri());

  return async () => {
    await container.stop();
  };
}
