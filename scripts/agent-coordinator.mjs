import {mkdir, readFile, readdir, writeFile, appendFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root=path.resolve(import.meta.dirname,'..');
const rolesPath=path.join(root,'.agents','roles.json');
const taskDir=path.join(root,'.runtime','agents','tasks');
const eventsPath=path.join(root,'.runtime','agents','events.jsonl');
const validStatuses=['PLANNED','READY','RUNNING','BLOCKED','FAILED','REVIEW','VERIFYING','DONE'];

async function loadRoles(){return JSON.parse(await readFile(rolesPath,'utf8'));}
async function loadTasks(){
  if(!existsSync(taskDir))return [];
  const names=(await readdir(taskDir)).filter(name=>name.endsWith('.json'));
  return Promise.all(names.map(async name=>JSON.parse(await readFile(path.join(taskDir,name),'utf8'))));
}
function validateTask(task,roles,tasks){
  const errors=[];
  if(!/^TASK-[0-9]+$/.test(task.id||''))errors.push('id must match TASK-123');
  if(!roles.roles[task.role])errors.push(`unknown role: ${task.role}`);
  if(!validStatuses.includes(task.status))errors.push(`unknown status: ${task.status}`);
  const ids=new Set(tasks.map(item=>item.id));
  for(const dependency of task.dependencies||[])if(dependency===task.id||!ids.has(dependency))errors.push(`missing dependency: ${dependency}`);
  if(!(task.acceptance||[]).length)errors.push('acceptance must not be empty');
  if(!(task.writeScope||[]).every(scope=>typeof scope==='string'&&scope.length))errors.push('writeScope must contain strings');
  return errors;
}
function readyTasks(tasks){
  const byId=new Map(tasks.map(task=>[task.id,task]));
  return tasks.filter(task=>task.status==='PLANNED'&&validateTask(task,{roles:{[task.role]:{}}},tasks).filter(error=>!error.startsWith('unknown role')).length===0&&
    (task.dependencies||[]).every(id=>byId.get(id)?.status==='DONE'));
}
async function event(type,data){
  await mkdir(path.dirname(eventsPath),{recursive:true});
  await appendFile(eventsPath,JSON.stringify({at:new Date().toISOString(),type,...data})+'\n');
}
async function transition(id,status){
  if(!validStatuses.includes(status))throw new Error(`invalid status: ${status}`);
  const tasks=await loadTasks(); const task=tasks.find(item=>item.id===id);
  if(!task)throw new Error(`task not found: ${id}`);
  task.status=status; task.updatedAt=new Date().toISOString();
  if(status==='FAILED'&&!task.lastError)task.lastError='unspecified failure';
  await writeFile(path.join(taskDir,`${id}.json`),JSON.stringify(task,null,2)+'\n');
  await event('status_changed',{id,status});
  console.log(`${id} -> ${status}`);
}
async function main(){
  const [command,...args]=process.argv.slice(2); const roles=await loadRoles(); const tasks=await loadTasks();
  if(command==='ready'){
    for(const task of readyTasks(tasks))console.log(`${task.id}\t${task.role}\t${task.title}`);
    return;
  }
  if(command==='validate'){
    const errors=tasks.flatMap(task=>validateTask(task,roles,tasks).map(error=>`${task.id}: ${error}`));
    if(errors.length){console.error(errors.join('\n'));process.exitCode=1;return;}
    console.log(`validated ${tasks.length} task(s)`); return;
  }
  if(command==='transition'){await transition(args[0],args[1]);return;}
  console.log('Usage: node scripts/agent-coordinator.mjs <ready|validate|transition TASK-123 STATUS>');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
