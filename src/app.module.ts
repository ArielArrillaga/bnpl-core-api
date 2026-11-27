import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClockModule } from './common/clock/clock.module.js';
import { DatabaseModule } from './common/database/database.module.js';
import { IdempotencyModule } from './common/idempotency/idempotency.module.js';
import { LoggingModule } from './common/logging/logging.module.js';
import { RateLimitModule } from './common/rate-limit/rate-limit.module.js';
import { envSchema } from './config/env.schema.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CreditModule } from './modules/credit/credit.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { DelinquencyModule } from './modules/delinquency/delinquency.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { LedgerModule } from './modules/ledger/ledger.module.js';
import { MerchantsModule } from './modules/merchants/merchants.module.js';
import { MetricsModule } from './modules/metrics/metrics.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { OutboxModule } from './modules/outbox/outbox.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { PurchasesModule } from './modules/purchases/purchases.module.js';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module.js';
import { SettlementsModule } from './modules/settlements/settlements.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validationSchema: envSchema,
    }),
    LoggingModule,
    DatabaseModule,
    ClockModule,
    // Global guards run in module order: rate limit, then authentication, then roles.
    RateLimitModule,
    AuthModule,
    IdempotencyModule,
    HealthModule,
    MetricsModule,
    UsersModule,
    CustomersModule,
    MerchantsModule,
    CreditModule,
    LedgerModule,
    PurchasesModule,
    SettlementsModule,
    PaymentsModule,
    DelinquencyModule,
    OutboxModule,
    NotificationsModule,
    ReconciliationModule,
  ],
})
export class AppModule {}
