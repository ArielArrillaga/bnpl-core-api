import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller.js';
import { MigrationsHealthIndicator } from './migrations.health.js';

@Module({
  // On SIGTERM, readiness answers 503 for this long before Nest closes, so the
  // load balancer stops routing new requests first.
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 2000 })],
  controllers: [HealthController],
  providers: [MigrationsHealthIndicator],
})
export class HealthModule {}
