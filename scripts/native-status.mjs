import dotenv from 'dotenv';
import path from 'node:path';
dotenv.config({path:path.resolve(import.meta.dirname,'../.env.native.local'),override:true,quiet:true});
const {default:pg}=await import('pg');
const {createClient}=await import('redis');
const {default:amqp}=await import('amqplib');
const checks=await Promise.allSettled([
  (async()=>{const db=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});try{await db.connect();return {service:'postgres',version:(await db.query('SHOW server_version')).rows[0].server_version};}finally{await db.end();}})(),
  (async()=>{const client=createClient({url:process.env.REDIS_URL,socket:{connectTimeout:5000,reconnectStrategy:false}});client.on('error',()=>{});try{await client.connect();return {service:'redis',ping:await client.ping(),version:(await client.info('server')).match(/redis_version:([^\r\n]+)/)?.[1]};}finally{if(client.isOpen)await client.quit();}})(),
  (async()=>{const connection=await amqp.connect(process.env.RABBITMQ_URL,{timeout:5000});try{const channel=await connection.createChannel();await channel.close();return {service:'rabbitmq',amqp:'connected'};}finally{await connection.close();}})()
]);
checks.forEach((check,i)=>console.log(JSON.stringify(check.status==='fulfilled'?check.value:{service:['postgres','redis','rabbitmq'][i],status:'unavailable',code:check.reason.code||check.reason.name})));
if(checks.some(x=>x.status==='rejected'))process.exitCode=1;
