import 'dotenv/config';
import {spawn} from 'node:child_process';
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const root=path.resolve(import.meta.dirname,'..');
const data=process.env.DATA_DIR||path.join(root,'data');
export function collectionDate(now=new Date()){
  const local=new Date(now.getTime()+8*3600000);
  if([0,6].includes(local.getUTCDay())||local.getUTCHours()*60+local.getUTCMinutes()<15*60+40)return null;
  return local.toISOString().slice(0,10);
}
async function read(name){try{return JSON.parse(await readFile(path.join(data,name),'utf8'));}catch{return null;}}
async function status(value){await mkdir(data,{recursive:true});const file=path.join(data,'breadth-update-status.json');await writeFile(file+'.tmp',JSON.stringify({...value,updatedAt:new Date().toISOString()},null,2));await rename(file+'.tmp',file);}
function run(script,args=[]){return new Promise((resolve,reject)=>{
  const child=spawn(process.env.BREADTH_PYTHON_BIN||process.env.PYTHON_BIN||(process.platform==='win32'?'python':'python3'),[path.join(root,'scripts',script),...args],{cwd:root,windowsHide:true,stdio:'inherit',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`${script} exited ${code}`)));
});}
export async function updateBreadth(date){
  await status({status:'running',date});
  try{
    // Snapshot also supplies a dated close for the daily-history calendar check.
    try{await run('collect.py');}catch(error){console.error(error.message);}
    const year=await read('breadth-year.json');
    if(year?.records?.at(-1)?.date!==date){
      const history=await read(`history-${date.slice(0,4)}-daily.json`);
      const refresh=history?.metadata?.requestedEnd===date&&history?.metadata?.status==='complete'&&history?.records?.at(-1)?.date!==date;
      await run('collect_month.py',['--period','year','--end',date,'--workers','8',...(refresh?['--refresh-cache']:[])]);
    }
    await run('collect_month.py',['--end',date,'--reuse']);
    await run('collect_index.py');
    const latest=(await read('breadth-year.json'))?.records?.at(-1)?.date;
    if(latest!==date)throw Error(`Upstream daily history is only available through ${latest||'unknown'}; will retry.`);
    await status({status:'completed',date,latest});
  }catch(error){await status({status:'failed',date,error:error.message});throw error;}
}
async function main(){
  console.log('Daily breadth collector active: Asia/Shanghai weekdays after 15:40; retries hourly.');
  while(true){
    const date=collectionDate();
    if(date){
      const previous=await read('breadth-update-status.json');
      if(previous?.status!=='completed'||previous.date!==date){try{await updateBreadth(date);}catch(error){console.error(error.message);}}
    }
    await new Promise(resolve=>setTimeout(resolve,60*60*1000));
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();
