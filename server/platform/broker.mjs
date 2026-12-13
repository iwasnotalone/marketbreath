import amqp from 'amqplib';
import {queues} from './config.mjs';
export async function connectBroker() {
  const connection=await amqp.connect(process.env.RABBITMQ_URL||'amqp://localhost',{timeout:5000});
  connection.on('error',()=>{});
  const channel=await connection.createConfirmChannel();channel.on('error',()=>{});
  await channel.assertExchange('stock.tasks','direct',{durable:true});
  await channel.assertExchange('stock.dead','direct',{durable:true});
  for(const name of Object.values(queues)){
    await channel.assertQueue(name+'.dead',{durable:true,arguments:{'x-queue-type':'quorum'}});
    await channel.bindQueue(name+'.dead','stock.dead',name);
    await channel.assertQueue(name,{durable:true,arguments:{'x-queue-type':'quorum','x-dead-letter-exchange':'stock.dead','x-dead-letter-routing-key':name}});
    await channel.bindQueue(name,'stock.tasks',name);
  }
  return {connection,channel};
}
export function publish(channel,task,eventId) {
  return new Promise((resolve,reject)=>{
    let returned=false;
    const onReturn=message=>{if(message.properties.messageId===eventId)returned=true;};channel.on('return',onReturn);
    const timer=setTimeout(()=>{channel.off('return',onReturn);reject(Error('RabbitMQ confirm timeout'));},10000);
    try{channel.publish('stock.tasks',queues[task.kind],Buffer.from(JSON.stringify({version:1,task_id:task.id,trace_id:task.trace_id})),{persistent:true,mandatory:true,messageId:eventId,contentType:'application/json',headers:{trace_id:task.trace_id}},error=>{clearTimeout(timer);channel.off('return',onReturn);if(error||returned)reject(error||Error('Message unroutable'));else resolve();});}
    catch(error){clearTimeout(timer);channel.off('return',onReturn);reject(error);}
  });
}
