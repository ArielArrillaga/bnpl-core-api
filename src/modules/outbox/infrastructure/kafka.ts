import { Logger } from '@nestjs/common';
import { Kafka, logLevel, type LogEntry } from 'kafkajs';

/**
 * One kafkajs client for the app, its logs routed to the app's logger.
 * kafkajs is in maintenance mode; Confluent's @confluentinc/kafka-javascript
 * offers a compatible API on librdkafka should it need replacing (ADR 0014).
 */
export function createKafka(clientId: string, brokers: string[]): Kafka {
  const logger = new Logger('Kafka');
  return new Kafka({
    clientId,
    brokers,
    logLevel: logLevel.WARN,
    logCreator:
      () =>
      ({ level, log }: LogEntry) => {
        const { message, ...extra } = log;
        if (level <= logLevel.ERROR) logger.error(extra, message);
        else logger.warn(extra, message);
      },
    retry: { retries: 5 },
  });
}

/**
 * Creates the topics once, before anything produces or subscribes: a
 * consumer subscribing first would get them auto-created by the broker with
 * its defaults (one partition). Production would own topics in
 * infrastructure code; this keeps the local setup zero-config.
 */
export class KafkaTopics {
  private readonly logger = new Logger(KafkaTopics.name);
  private ready: Promise<void> | undefined;

  constructor(
    private readonly kafka: Kafka,
    private readonly topics: readonly string[],
    private readonly partitions = 3,
  ) {}

  ensure(): Promise<void> {
    this.ready ??= this.create().catch((error: unknown) => {
      this.ready = undefined; // let the next caller try again
      throw error;
    });
    return this.ready;
  }

  private async create(): Promise<void> {
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      const existing = new Set(await admin.listTopics());
      const missing = this.topics.filter((topic) => !existing.has(topic));
      if (missing.length === 0) return;
      await admin.createTopics({
        waitForLeaders: true,
        topics: missing.map((topic) => ({
          topic,
          numPartitions: this.partitions,
        })),
      });
      this.logger.log({ topics: missing }, 'Kafka topics created');
    } finally {
      await admin.disconnect();
    }
  }
}
