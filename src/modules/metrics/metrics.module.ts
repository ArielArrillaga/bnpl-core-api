import { Global, Module } from '@nestjs/common';
import { DatabaseGauges } from './database-gauges.js';
import { MetricsController } from './metrics.controller.js';
import { Metrics } from './metrics.js';

/** Global: any module may record a metric without importing this one. */
@Global()
@Module({
  controllers: [MetricsController],
  providers: [Metrics, DatabaseGauges],
  exports: [Metrics],
})
export class MetricsModule {}
