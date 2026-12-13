import {randomBytes} from 'node:crypto';
import {trace,context,TraceFlags} from '@opentelemetry/api';
import {NodeSDK} from '@opentelemetry/sdk-node';
import {OTLPTraceExporter} from '@opentelemetry/exporter-trace-otlp-http';
let sdk;
if(process.env.OTEL_EXPORTER_OTLP_ENDPOINT) { sdk=new NodeSDK({traceExporter:new OTLPTraceExporter()}); sdk.start(); }
export const traceId=()=>randomBytes(16).toString('hex');
export function log(event,fields={}) { console.log(JSON.stringify({time:new Date().toISOString(),event,...fields})); }
export async function span(name,task,fn) {
  const parent=trace.setSpanContext(context.active(),{traceId:task.trace_id,spanId:task.id.replaceAll('-','').slice(0,16),traceFlags:TraceFlags.SAMPLED,isRemote:true});
  return trace.getTracer('stock-agent').startActiveSpan(name,{},parent,async current=>{
    const start=Date.now();
    try{return await fn();}catch(error){current.setStatus({code:2,message:error.code||error.name});throw error;}
    finally{log(name,{trace_id:task.trace_id,task_id:task.id,attempt_id:task.attempt_id,duration_ms:Date.now()-start});current.end();}
  });
}
export const shutdownTelemetry=()=>sdk?.shutdown();
