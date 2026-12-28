import type {DispatcherClient,OutboxTask,Transaction} from './dispatcher.types.ts';

export class DispatcherRepository {
  private readonly transaction:Transaction;
  constructor(transaction:Transaction){this.transaction=transaction;}

  withNext(handle:(client:DispatcherClient,task:OutboxTask)=>Promise<void>):Promise<boolean>{
    return this.transaction(async client=>{
      const {rows}=await client.query<OutboxTask>(
        'SELECT o.id AS event_id,t.* FROM task_outbox o JOIN agent_tasks t ON t.id=o.task_id '+
        'WHERE o.sent_at IS NULL AND o.available_at<=now() ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT 1');
      if(!rows[0])return false;
      await handle(client,rows[0]);
      return true;
    });
  }

  async delivered(client:DispatcherClient,eventId:string){
    await client.query('UPDATE task_outbox SET sent_at=now(),publish_attempts=publish_attempts+1,last_error=NULL WHERE id=$1',[eventId]);
  }

  async retry(client:DispatcherClient,eventId:string,message:string){
    await client.query("UPDATE task_outbox SET publish_attempts=publish_attempts+1,last_error=$2,available_at=now()+interval '5 seconds' WHERE id=$1",[eventId,message]);
  }
}
