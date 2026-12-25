import {queues} from './config.mjs';

export function createCompact(consume) {
  // RabbitMQ prefetch is per consumer. Keep one execution lane across channels.
  let tail = Promise.resolve();
  return {
    async subscribe(channel, signal) {
      await channel.prefetch(1);
      for (const [kind, queue] of Object.entries(queues)) {
        if (signal.aborted) return;
        await channel.consume(queue, message => {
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
