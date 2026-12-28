import type {DispatcherRepository} from './dispatcher.repository.ts';
import type {Broker,DispatcherRuntime} from './dispatcher.types.ts';

export class DispatcherService<Channel> {
  private readonly repository:DispatcherRepository;
  private readonly runtime:DispatcherRuntime<Channel>;
  private stopped=false;
  private broker?:Broker<Channel>;

  constructor(repository:DispatcherRepository,runtime:DispatcherRuntime<Channel>){
    this.repository=repository;
    this.runtime=runtime;
  }

  stop(){this.stopped=true;}

  private async poll(){
    const runtime=this.runtime;
    if(!this.broker){
      const broker=await runtime.connectBroker();
      this.broker=broker;
      broker.connection.on('close',()=>{
        if(this.broker===broker)this.broker=undefined;
      });
    }
    await runtime.recover();
    await runtime.recoverBilling?.();
    const sent=await this.repository.withNext(async (client,task)=>{
      try{
        if(task.status==='queued'){
          if(!this.broker)throw Error('Broker connection closed');
          await runtime.publish(this.broker.channel,task,task.event_id);
        }
        await this.repository.delivered(client,task.event_id);
        runtime.log('outbox.delivered',{task_id:task.id,trace_id:task.trace_id});
      }catch(error){
        const message=error instanceof Error?error.message:String(error);
        await this.repository.retry(client,task.event_id,message);
      }
    });
    if(!sent)await runtime.delay(1000);
  }

  async run(){
    const runtime=this.runtime;
    while(!this.stopped){
      try{
        await this.poll();
      }catch(error){
        const code=error && typeof error==='object' && 'code' in error && error.code;
        runtime.log('dispatcher.unavailable',{code:code || (error instanceof Error?error.name:'Error')});
        await this.broker?.connection.close().catch(()=>{});
        this.broker=undefined;
        await runtime.delay(3000);
      }
    }
    try{
      await this.broker?.connection.close();
    }finally{
      try{await runtime.endPool();}
      finally{await runtime.shutdownTelemetry();}
    }
  }
}
