import type { EventEnvelope } from '../domain/domain-events.js';

export interface OutgoingMessage {
  topic: string;
  /** The aggregate id: Kafka keeps messages with one key in order. */
  key: string;
  envelope: EventEnvelope;
}

/**
 * The port to the message broker (Spring: an interface over KafkaTemplate).
 * `publish` resolves only once the broker acknowledged every message; if it
 * throws, none is considered published and all are sent again later.
 */
export abstract class EventPublisher {
  abstract publish(messages: OutgoingMessage[]): Promise<void>;
}

/** Keeps what was published in memory. Tests, and the app with no broker configured. */
export class InMemoryEventPublisher extends EventPublisher {
  readonly published: OutgoingMessage[] = [];
  private failuresLeft = 0;

  /** The next `times` calls fail, as an unreachable broker would. */
  failNext(times = 1): this {
    this.failuresLeft = times;
    return this;
  }

  publish(messages: OutgoingMessage[]): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft--;
      return Promise.reject(new Error('Broker unreachable (simulated)'));
    }
    this.published.push(...messages);
    return Promise.resolve();
  }

  reset(): void {
    this.published.length = 0;
    this.failuresLeft = 0;
  }
}
