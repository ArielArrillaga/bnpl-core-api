import {
  type ArgumentsHost,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  ServiceUnavailableException,
  UseFilters,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/auth/decorators.js';
import { MigrationsHealthIndicator } from './migrations.health.js';

/**
 * Probes answer with Terminus' own body, not problem details: orchestrators
 * only read the status code and humans want the per-check breakdown.
 */
@Catch(ServiceUnavailableException)
class HealthCheckFailedFilter implements ExceptionFilter {
  catch(exception: ServiceUnavailableException, host: ArgumentsHost): void {
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(exception.getStatus())
      .json(exception.getResponse());
  }
}

@ApiTags('health')
@Public()
@SkipThrottle({ default: true })
@Controller({ path: 'health', version: VERSION_NEUTRAL })
@UseFilters(HealthCheckFailedFilter)
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: TypeOrmHealthIndicator,
    private readonly migrations: MigrationsHealthIndicator,
  ) {}

  /** Liveness: the process is up. Never touches dependencies (a restart doesn't fix a database). */
  @Get('live')
  @ApiOkResponse({ description: 'Process is alive' })
  live() {
    return { status: 'ok' };
  }

  /** Readiness: can serve traffic (database reachable, schema up to date). */
  @Get('ready')
  @HealthCheck()
  @ApiOkResponse({ description: 'Ready to serve traffic' })
  @ApiServiceUnavailableResponse({ description: 'A dependency check failed' })
  ready() {
    return this.health.check([
      () => this.database.pingCheck('database', { timeout: 1000 }),
      () => this.migrations.isUpToDate('migrations'),
    ]);
  }
}
