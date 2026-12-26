import {queues} from '../../platform/config.mjs';
import type {Channel, Delivery, Kind} from './worker.types.ts';

type Consumer = (channel: Channel, message: Delivery, kind: Kind, signal: AbortSignal) => Promise<void>;

export function createCompact(consume: Consumer) {
  // Prefetch is per consumer. Share one execution lane across queues and reconnects.
  let tail = Promise.resolve();
  return {
    async subscribe(channel: Channel, signal: AbortSignal) {
      await channel.prefetch(1);
      for (const kind of Object.keys(queues) as Kind[]) {
        if (signal.aborted) return;
        await channel.consume(queues[kind], message => {
          if (!message || signal.aborted) return;
          tail = tail.then(() => {
            if (!signal.aborted) return consume(channel, message, kind, signal);
          }).catch(async () => {
            // Return unsettled deliveries to RabbitMQ on unexpected handler failure.
            try { await channel.close(); } catch { /* already closed */ }
          });
          return tail;
        }, {noAck:false});
      }
    },
    drain: () => tail,
  };
}
