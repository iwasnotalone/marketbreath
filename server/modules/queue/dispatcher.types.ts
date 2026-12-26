export type OutboxTask = {
  event_id:string;
  id:string;
  trace_id:string;
  kind:string;
  status:string;
};

export interface DispatcherClient {
  query<Row>(sql:string,args?:string[]):Promise<{rows:Row[]}>;
}
export type Transaction = (work:(client:DispatcherClient)=>Promise<boolean>)=>Promise<boolean>;

export interface Broker<Channel> {
  channel:Channel;
  connection:{
    on(event:'close',listener:()=>void):void;
    close():Promise<void>;
  };
}

export interface DispatcherRuntime<Channel> {
  connectBroker():Promise<Broker<Channel>>;
  publish(channel:Channel,task:OutboxTask,eventId:string):Promise<unknown>;
  recover():Promise<unknown>;
  recoverBilling?():Promise<unknown>;
  delay(ms:number):Promise<void>;
  log(event:string,fields:Record<string,unknown>):void;
  endPool():Promise<void>;
  shutdownTelemetry():Promise<void>;
}
