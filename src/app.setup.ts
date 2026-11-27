import { VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { requestContextMiddleware } from './common/context/request-context.js';
import { ProblemDetailsFilter } from './common/errors/problem-details.filter.js';
import { createValidationPipe } from './common/validation/validation.pipe.js';
import type { Env } from './config/env.schema.js';
import { httpMetricsMiddleware } from './modules/metrics/http-metrics.middleware.js';
import { Metrics } from './modules/metrics/metrics.js';

/**
 * Everything that shapes the HTTP surface. Shared by main.ts and the e2e
 * tests, so tests exercise the same pipes, filters and versioning as production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.useLogger(app.get(Logger));
  // First: everything after it, logs and the outbox included, sees the correlation id.
  app.use(requestContextMiddleware);
  app.use(httpMetricsMiddleware(app.get(Metrics)));
  app.use(helmet());

  const origins = config.get('CORS_ORIGINS', { infer: true });
  app.enableCors({
    origin: origins.length > 0 ? origins : false,
    // Response headers browser clients are allowed to read.
    exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'Retry-After'],
  });

  // Routes live under /v1 by default; probes opt out with VERSION_NEUTRAL.
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks();

  setupOpenApi(app);
}

function setupOpenApi(app: NestExpressApplication): void {
  const document = new DocumentBuilder()
    .setTitle('BNPL Core API')
    .setDescription(
      'Credit lines, installment purchases, payments with retries, double-entry ledger and reconciliation.',
    )
    .setVersion('1')
    .addBearerAuth()
    .build();

  SwaggerModule.setup('docs', app, () =>
    SwaggerModule.createDocument(app, document),
  );
}
