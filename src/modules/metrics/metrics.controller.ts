import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Get,
  Headers,
  Res,
  UnauthorizedException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/auth/decorators.js';
import type { Env } from '../../config/env.schema.js';
import { Metrics } from './metrics.js';

/**
 * Prometheus scrape endpoint (Spring: /actuator/prometheus). Outside /v1
 * and the user JWT: scrapers use METRICS_TOKEN as a bearer token when it is
 * set. Without it the endpoint is open, which is fine locally and on a
 * private network, not on a public URL.
 */
@ApiExcludeController()
@Public()
@SkipThrottle({ default: true })
@Controller({ path: 'metrics', version: VERSION_NEUTRAL })
export class MetricsController {
  private readonly token: Buffer | null;

  constructor(
    private readonly metrics: Metrics,
    config: ConfigService<Env, true>,
  ) {
    const token = config.get('METRICS_TOKEN', { infer: true });
    this.token = token ? Buffer.from(`Bearer ${token}`) : null;
  }

  @Get()
  async scrape(
    @Headers('authorization') authorization: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    if (this.token && !this.authorized(authorization)) {
      throw new UnauthorizedException('A valid metrics token is required.');
    }
    res
      .type(this.metrics.registry.contentType)
      .send(await this.metrics.registry.metrics());
  }

  private authorized(header: string | undefined): boolean {
    const given = Buffer.from(header ?? '');
    return (
      given.length === this.token!.length && timingSafeEqual(given, this.token!)
    );
  }
}
