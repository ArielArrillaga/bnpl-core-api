import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import type { Env } from '../../config/env.schema.js';

const ONE_MINUTE_MS = 60_000;

/**
 * Two budgets per client IP: a general one for every route, and a much
 * stricter one for /v1/auth (credential stuffing, refresh abuse).
 * Counters live in memory, so with several replicas each one counts on its
 * own; a shared store (Redis) is the fix once the service scales out.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        throttlers: [
          {
            name: 'default',
            ttl: ONE_MINUTE_MS,
            limit: config.get('THROTTLE_LIMIT', { infer: true }),
          },
          {
            name: 'auth',
            ttl: ONE_MINUTE_MS,
            limit: config.get('THROTTLE_AUTH_LIMIT', { infer: true }),
            skipIf: (context) =>
              !context
                .switchToHttp()
                .getRequest<Request>()
                .path.startsWith('/v1/auth/'),
          },
        ],
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class RateLimitModule {}
