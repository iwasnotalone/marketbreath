import { readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { z } from 'zod';
import { validationCommand } from './agent-git.mjs';

const text = z.string().trim().min(1);
const items = z.array(text).min(1);
const spec = z.strictObject({
  name: text, requirements: items, design: text,
  acceptance: z.record(z.string().regex(/^AC-\d+$/), text),
  tasks: z.array(z.strictObject({
    id: text, title: text, role: text, objective: text,
    dependencies: z.array(text).default([]),
    readScope: z.array(text).default([]), writeScope: items,
    covers: items, validation: items
  })).min(1)
});

export async function plan(file, {dir,tasks,schema,roles,checkQueue}) {
  if (!file) throw Error('Usage: plan specs/<name>.yaml');
  const source = await readFile(file,'utf8');
  const input = spec.parse(parse(source,{maxAliasCount:0}));
  const hash = createHash('sha256').update(source.replace(/\r\n/g,'\n')).digest('hex');
  const covered = new Set();
  const pending = input.tasks.map(({covers,...fields})=>{
    if (tasks.has(fields.id)) throw Error('duplicate task '+fields.id);
    fields.validation.forEach(command=>validationCommand(command));
    const acceptance = covers.map(key=>{
      if (!Object.hasOwn(input.acceptance,key)) throw Error('unknown criterion '+key);
      covered.add(key);
      return key+' '+input.acceptance[key];
    });
    const task = schema.parse({...fields,acceptance,status:'PLANNED',version:3,
      spec:{name:input.name,hash,file,requirements:input.requirements,design:input.design},
      createdAt:new Date().toISOString()});
    tasks.set(task.id,task);
    return task;
  });
  for(const key of Object.keys(input.acceptance)) {
    if (!covered.has(key)) throw Error('uncovered criterion '+key);
  }
  checkQueue(tasks,roles);
  const written = [];
  try {
    for(const task of pending){
      const target = path.join(dir,task.id+'.json');
      await writeFile(target,JSON.stringify(task,null,2)+'\n',{flag:'wx'});
      written.push(target);
    }
  } catch(error){
    await Promise.all(written.map(file=>unlink(file)));
    throw error;
  }
  console.log(input.name, hash, pending.map(t=>t.id).join(' '));
}
