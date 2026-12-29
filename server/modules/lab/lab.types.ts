import type { Request, RequestHandler } from 'express';

export type LabRequest = Request<{id:string}> & {user:{id:string}};
export type LabAuth = {protectWrite:RequestHandler; requireAuth:RequestHandler};
export type LabOptions = {
  auth: LabAuth;
  limit?: (key:string,count:number,seconds:number)=>boolean|Promise<boolean>;
  clock?: ()=>number;
  store?: object;
  answer?: (owner:string,provider:string,messages:unknown[],signal:AbortSignal,kind?:string)=>Promise<unknown>;
  run?: (code:string,options:object)=>Promise<unknown>;
  snapshot?: ()=>unknown;
  marketFetcher?: (market:unknown,directory:string)=>Promise<void>;
  audit?: (event:object)=>void;
};
