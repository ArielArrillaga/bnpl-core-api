import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from '../app.module.js';
import { seedDemoData } from './demo-data.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed demo data with NODE_ENV=production.');
  process.exit(1);
}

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
