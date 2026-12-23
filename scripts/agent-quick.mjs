import {lstatSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {routeSkills} from './agent-skill-router.mjs'

function requireSmall(condition,reason){
  if(!condition)throw Error('escalate: '+reason)
}

async function cssOnly(before,after){
  const {default:postcss}=await import('postcss')
  const parse=text=>{
    const tree=postcss.parse(text),values=[]
    tree.walkDecls(d=>{values.push([d.prop,d.value]);d.value='__value__'})
    return {shape:tree.toString(),values}
  }
  const a=parse(before),b=parse(after)
  requireSmall(a.shape===b.shape&&a.values.length===b.values.length,'CSS structure')
  for(const [i,[key,value]] of b.values.entries()){
    if(a.values[i][1]===value)continue
    const limit=/^(padding|margin|border-radius)$/.test(key)?4:key==='gap'?2:1
    for(const v of [a.values[i][1],value]){
      const length=/^(?:padding|margin|border-radius|gap|row-gap|column-gap|font-size|letter-spacing)/.test(key)
      requireSmall(length?v.split(/\s+/).length<=limit&&v.split(/\s+/).every(n=>/^(?:0|\d+(?:\.\d+)?(?:px|rem|em))$/.test(n)):/^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(v),'non-cosmetic value')
    }
    const color=/^(?:color|background(?:-color)?|border-color|outline-color|accent-color|fill|stroke|--[\w-]+)$/.test(key)&&/^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value)
    const size=(key!=='font-size'||(/^(?:\d+(?:\.\d+)?)(?:px|rem|em)$/.test(value)&&parseFloat(value)>=(value.endsWith('em')?0.75:12)))&&/^(?:(?:padding|margin|gap)(?:-(?:top|right|bottom|left))?|row-gap|column-gap|font-size|letter-spacing|border-radius)$/.test(key)&&value.split(/\s+/).length<=4&&value.split(/\s+/).every(v=>/^(?:0|\d{1,2}(?:\.\d+)?(?:px|rem|em))$/.test(v)&&parseFloat(v)<=(v.endsWith('em')?4:64))
    requireSmall(color||size,'CSS '+key)
  }
}

async function textOnly(before,after){
  const {parseSync}=await import('rolldown/utils')
  function shape(text){
    const {program,errors}=parseSync('view.tsx',text)
    requireSmall(!errors.length,'TSX syntax')
    const spans=[]
    function visit(node){
      if(!node||typeof node!=='object')return
      if(node.type==='JSXElement'&&/^(option|textarea|script|style)$/i.test(node.openingElement.name.name))return
      if(node.type==='JSXText'&&node.value.trim())spans.push([node.start,node.end])
      else Object.values(node).forEach(visit)
    }
    visit(program)
    spans.sort((a,b)=>a[0]-b[0])
    let start=0
    const parts=spans.map(([from,to])=>{const part=text.slice(start,from);start=to;return part})
    return JSON.stringify([...parts,text.slice(start)])
  }
  requireSmall(shape(before)===shape(after),'not plain JSX text')
}

export async function quick(title,git){
  const log='CHANGELOG.md'
  const sha=()=>git('rev-parse','HEAD').trim()
  const base=sha(),tree=git('write-tree').trim()
  const clean=()=>!git('status','--porcelain','--',log)&&lstatSync(log).isFile()
  requireSmall(title&&title.length<=100&&!/[\r\n<>[\]`]/.test(title),'title')
  requireSmall(clean(),'uncommitted changelog')
  const files=git('diff','--cached','--name-only','--no-renames','-z','HEAD').split('\0').filter(Boolean)
  requireSmall(files.length&&files.length<=5,'stage 1–5 files')
  const route=routeSkills(title,files,{})
  requireSmall(!route.critical&&!route.debug&&!/重构|迁移|架构|权限|交易规则|计费|重写|refactor|migration/i.test(title),'risk')
  requireSmall(files.every(f=>/^(?:README\.md|docs\/[\w./-]+\.md|src\/[\w./-]+\.(?:css|tsx))$/.test(f)),'path')
  const unchanged=()=>!git('diff','--name-only','--',...files)
  requireSmall(unchanged(),'mixed edits')
  const modes=git('diff','--cached','--raw','--no-renames','HEAD').trim().split('\n')
  requireSmall(modes.every(line=>/^:100644 100644 \w+ \w+ M\t/.test(line)),'only tracked edits')
  const lines=git('diff','--cached','--numstat','HEAD').trim().split('\n').reduce((sum,row)=>{
    const [add,del]=row.split('\t');return sum+Number(add)+Number(del)
  },0)
  requireSmall(lines>0&&lines<=60,'size')
  git('diff','--cached','--check','HEAD')
  for(const f of files){
    const before=git('show',base+':'+f),after=git('show',tree+':'+f)
    requireSmall(after.trim()&&!after.includes('\uFFFD'),'empty or invalid text')
    if(f.endsWith('.css'))await cssOnly(before,after)
    if(f.endsWith('.tsx'))await textOnly(before,after)
  }
  requireSmall(clean()&&unchanged()&&sha()===base&&git('write-tree').trim()===tree,'changed during validation')
  const old=readFileSync(log,'utf8')
  const index=old.search(/^## /m)
  const note=`## S · ${title}（${new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})}）\n\n- 文件：${files.join('、')}\n- 快检：暂存差异及结构检查通过；未证明页面已生效。\n- 回滚参考：\`${base.slice(0,10)}\`；变更树：\`${tree}\`。`
  const tmp=log+'.'+randomUUID()
  writeFileSync(tmp,(index<0?old:old.slice(0,index)).trimEnd()+'\n\n'+note+'\n\n'+(index<0?'':old.slice(index)),{flag:'wx'})
  renameSync(tmp,log)
  console.log(`S quick: ${files.length} files; review CHANGELOG.md, verify UI then commit scoped files`)
}