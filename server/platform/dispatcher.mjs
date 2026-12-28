import 'dotenv/config';
import {billing,billingEnabled} from './billing.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {pool,transaction} from './db.mjs';
import {store} from './store.mjs';
import {connectBroker,publish} from './broker.mjs';
import {log,shutdownTelemetry} from './telemetry.mjs';
import {DispatcherRepository} from '../modules/queue/dispatcher.repository.ts';
import {DispatcherService} from '../modules/queue/dispatcher.service.ts';

const dispatcher=new DispatcherService(new DispatcherRepository(transaction),{
  connectBroker,publish,delay,log,shutdownTelemetry,
  recover:()=>store.recover(),
  recoverBilling:billingEnabled?()=>billing.recover():undefined,
  endPool:()=>pool.end(),
});
for(const event of ['SIGTERM','SIGINT'])process.on(event,()=>dispatcher.stop());
await dispatcher.run();
