import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import {
  createTestApp,
  runMigrations,
  startPostgres,
} from '../helpers/test-app.js';

describe('Health & HTTP surface (e2e)', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;

  beforeAll(async () => {
    postgres = await startPostgres();
    app = await createTestApp(postgres.getConnectionUri());
  });

  afterAll(async () => {
    await app?.close();
    await postgres?.stop();
  });

  it('GET /health/live answers 200 without touching dependencies', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);

    expect(res.body).toEqual({ status: 'ok' });
  });

  // Order matters: readiness is checked before and after the release step.
  it('GET /health/ready answers 503 while migrations are pending', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503);

    expect(res.body.status).toBe('error');
    expect(res.body.info.database.status).toBe('up');
    expect(res.body.error.migrations.status).toBe('down');
    expect(res.body.error.migrations.pending).toContain(
      'InitialSetup1795648833329',
    );
  });

  it('GET /health/ready answers 200 once migrations are applied', async () => {
    await runMigrations(postgres.getConnectionUri());

    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);

    expect(res.body.status).toBe('ok');
    expect(res.body.info.migrations.status).toBe('up');
  });

  it('runs the database session in UTC after migrations', async () => {
    const { DataSource } = await import('typeorm');
    const ds = new DataSource({
      type: 'postgres',
      url: postgres.getConnectionUri(),
    });
    await ds.initialize();
    const [{ TimeZone }] = await ds.query('SHOW timezone');
    await ds.destroy();

    expect(TimeZone).toBe('UTC');
  });

  it('generates an X-Request-Id when the caller sends none', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');

    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('echoes a valid incoming X-Request-Id', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'trace-abc-123');

    expect(res.headers['x-request-id']).toBe('trace-abc-123');
  });

  it('answers unknown routes with an RFC 9457 problem', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/does-not-exist')
      .set('X-Request-Id', 'trace-404')
      .expect(404);

    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toEqual({
      type: 'urn:bnpl:problem:not-found',
      title: 'Not Found',
      status: 404,
      detail: 'Cannot GET /v1/does-not-exist',
      instance: '/v1/does-not-exist',
      code: 'NOT_FOUND',
      requestId: 'trace-404',
    });
  });

  it('serves the OpenAPI document', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);

    expect(res.body.info.title).toBe('BNPL Core API');
    expect(Object.keys(res.body.paths)).toEqual(
      expect.arrayContaining(['/health/live', '/health/ready']),
    );
  });

  it('sets security headers', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers).not.toHaveProperty('x-powered-by');
  });
});
