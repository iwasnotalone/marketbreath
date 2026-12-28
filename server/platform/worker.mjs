import 'dotenv/config';
import {pool} from './db.mjs';
import {store, jobView} from './store.mjs';
import {connectBroker} from './broker.mjs';
import {execute} from './pipeline.mjs';
import {emit, redis} from './redis.mjs';
import {log, shutdownTelemetry} from './telemetry.mjs';
import {billingEnabled} from './billing.mjs';
import {WorkerService} from '../modules/queue/worker.service.ts';

const kind = process.argv[2];
const worker = new WorkerService(kind, {
  connectBroker,
  pool,
  store,
  jobView,
  execute,
  emit,
  log,
  billingEnabled,
  redis,
  shutdownTelemetry,
  delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
});
for (const event of ['SIGTERM', 'SIGINT']) process.on(event, () => worker.stop());
await worker.run();
