import {execFileSync} from 'node:child_process';
import {lstatSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const clean=value=>String(value).replace(/[\r\n`<>[\]]/g,' ').trim();
const list=items=>[...new Set(items)].join('、');
const sha=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export function record(root,tasks,id){
  if(!/^DEV-\d+$/.test(id))throw Error('usage: changelog DEV-编号');
  const batch=[...tasks.values()].filter(t=>t.spec?.name?.split(/\s/)[0]===id);
  if(!batch.length)throw Error('unknown version '+id);
  if(batch.some(t=>t.status!=='DONE'))return false;
  const {spec}=batch[0];
  if(batch.some(t=>t.spec.hash!==spec.hash||!sha.test(t.integratedHead)||!sha.test(t.workspace?.base)))throw Error('invalid batch');
  const file=join(root,'CHANGELOG.md');
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(stat&&!stat.isFile())throw Error('expected regular CHANGELOG.md');
  const old=stat?readFileSync(file,'utf8'):'# 变更日志\n';
  if(old.split(/\r?\n/).some(line=>line.split(/\s+/)[0]==='##'&&line.split(/[\s（]+/)[1]===id))return false;
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  const order=git('rev-list','--first-parent','HEAD').split('\n');
  batch.sort((a,b)=>order.indexOf(b.integratedHead)-order.indexOf(a.integratedHead));
  for(const t of batch){
    if(!order.includes(t.integratedHead)||order.indexOf(t.workspace.base)<=order.indexOf(t.integratedHead))throw Error('invalid integration range');
  }
  const end=batch.at(-1).integratedHead;
  let base=batch[0].workspace.base;
  // Include the planning commit only if it introduced the spec and no business files.
  if(/^specs\/[\w.-]+\.ya?ml$/.test(spec.file)&&order[order.indexOf(base)+1]){
    const added=git('diff','--name-only','--diff-filter=A',base+'^',base,'--',spec.file);
    const paths=git('diff','--name-only',base+'^',base).split('\n');
    if(added&&paths.every(p=>p===spec.file||p==='.agents/roles.json'))base=order[order.indexOf(base)+1];
  }
  const paths=git('-c','core.quotePath=false','diff','--name-only','--diff-filter=ACMRT','-z',base,end).split('\0').filter(Boolean);
  const pages=paths.filter(p=>/^src\/pages\/.*\.tsx$/.test(p)).map(p=>clean(p.slice(10,-4)));
  if(paths.includes('src/main.tsx'))pages.push('应用入口');
  if(paths.some(p=>p.startsWith('src/components/')))pages.push('共享组件');
  const pictures=paths.filter(p=>!/^docs\/api\/ui\d+-/.test(p)||Number(p.match(/ui(\d+)-/)[1])===Number(id.slice(4))).filter(p=>/^docs\/[\w./-]+\.(png|webp|jpe?g)$/i.test(p)).map(p=>`[${p.split('/').pop()}](${p})`);
  const checks=batch.flatMap(t=>t.verification?.results??[]);
  const passed=batch.every(t=>t.verification?.passed&&t.verification.results?.length&&t.qa?.verdict==='pass')&&checks.every(c=>c.exitCode===0);
  const date=git('show','-s','--format=%cs',end);
  const lines=[`## ${clean(spec.name)}（${date}）`,'',
    `- 需求：${list(spec.requirements.map(clean))}`,
    ...batch.map(t=>`- ${t.id} · ${clean(t.title)}（\`${t.integratedHead.slice(0,10)}\`）`),
    `- 涉及页面：${list(pages)||'未检测到直接页面改动'}`,
    `- 截图：${list(pictures)||'无已入库截图'}`,
    `- 验收：${passed?'队列验证通过':'证据不完整'}；${list(checks.map(c=>clean(c.command)))}。不代表已部署。`,
    `- Git 范围：\`${base.slice(0,10)}..${end.slice(0,10)}\`；回滚参考：\`${base.slice(0,10)}\`。`];
  const index=old.search(/^## /m);
  const prefix=index<0?old:old.slice(0,index);
  const next=prefix.trimEnd()+'\n\n'+lines.join('\n')+'\n\n'+(index<0?'':old.slice(index));
  const temp=file+'.'+randomUUID();
  writeFileSync(temp,next.trimEnd()+'\n',{flag:'wx'});
  renameSync(temp,file);
  return true;
}
