import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { seedDemoData } from './demo-data.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data with NODE_ENV=production.');
  process.exit(1);
}

// A one-off script, not a server: no workers, jobs or Kafka clients. Set
// before AppModule is imported, which is when the environment is validated.
Object.assign(process.env, {
  PAYMENT_WORKER_ENABLED: 'false',
  DELINQUENCY_JOB_ENABLED: 'false',
  RECONCILIATION_JOB_ENABLED: 'false',
  OUTBOX_PUBLISHER_ENABLED: 'false',
  KAFKA_CONSUMER_ENABLED: 'false',
});
const { AppModule } = await import('../app.module.js');

const app = await NestFactory.createApplicationContext(AppModule, {
  bufferLogs: true,
});
app.useLogger(app.get(Logger));

try {
  const created = await seedDemoData(app);
  app
    .get(Logger)
    .log(
      created.length > 0
        ? `Seeded: ${created.join(', ')}`
        : 'Demo data already present; nothing to do',
    );
} finally {
  await app.close();
}
