import {randomUUID} from 'node:crypto';
import {assert} from './config.mjs';
import {transaction} from './db.mjs';

async function snapshot(db,owner){
  const {rows}=await db.query(`SELECT s.enabled,i.id,i.kind,i.body AS text,i.updated_at AS "updatedAt",i.expires_at AS "expiresAt"
    FROM recall_settings s LEFT JOIN recall_items i ON i.owner_id=s.owner_id AND i.expires_at>now()
    WHERE s.owner_id=$1 ORDER BY i.updated_at DESC,i.id LIMIT 40`,[owner]);
  return {enabled:rows[0]?.enabled??false,items:rows.filter(row=>row.id).map(({enabled,...item})=>item)};
}

export function registerRecall(router,db){
  router.use('/recall',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  router.get('/recall',async(req,res)=>res.json(await snapshot(db,req.user.id)));
  // Every user action advances the consent barrier, including clear while enabled.
  const change=async(req,res)=>{
    const owner=req.user.id,id=req.params.id,put=req.method==='PUT';
    const enabled=!id&&put?req.body?.enabled:null;
    if(!id&&put)assert(typeof enabled==='boolean','请指定自动记忆开关');
    if(id)assert(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id),'记忆不存在',404);
    const text=typeof req.body?.text==='string'?req.body.text.trim():'';
    if(id&&put)assert(text&&text.isWellFormed()&&!text.includes('\0')&&[...text].length<=160,'记忆须为 1–160 字');
    res.json(await transaction(async client=>{
      await client.query(`INSERT INTO recall_settings(owner_id,enabled,updated_at) VALUES($1,coalesce($2,false),clock_timestamp())
        ON CONFLICT(owner_id) DO UPDATE SET enabled=coalesce($2,recall_settings.enabled),updated_at=clock_timestamp()`,[owner,enabled]);
      if(id){
        const where=' WHERE owner_id=$1 AND id=$2 AND expires_at>now()';
        const result=put?await client.query('UPDATE recall_items SET body=$3,updated_at=clock_timestamp()'+where,[owner,id,text])
          :await client.query('DELETE FROM recall_items'+where,[owner,id]);
        assert(result.rowCount,'记忆不存在',404);
      }else if(!put)await client.query('DELETE FROM recall_items WHERE owner_id=$1',[owner]);
      return snapshot(client,owner);
    },db));
  };
  for(const path of ['/recall','/recall/:id'])router.route(path).put(change).delete(change);
}

const aliases=[/成交量|放量|缩量|量能|量价/,/走势|趋势|行情|技术面|均线/,/估值|市盈率|市净率/,/财报|业绩|盈利|基本面/,/回撤|风险|止损/];
const horizon=/短线|短期|长线|长期|中线|波段/;
const style=/简短|简洁|简明|详细|详尽/;
const styleShort=/简短|简洁|简明/, styleLong=/详细|详尽/;
const horizonShort=/短线|短期/, horizonLong=/长线|长期|中线|波段/;
const negated=/(?:不看|不要|别|无需|不用|避免|不想|不想要)(短线|波段|长线|中线|长期|短期|简短|简洁|详细|详尽|简明)/g;
const research=/分析|研究|复盘|看看|股票|个股|交易|选股|投资|持有|买入|卖出|仓位|策略/;
const codes=text=>text.match(/(?<![0-9a-z])(?:sh|sz|bj)?(?:00[0123]|30[01]|60[0135]|688|920)[0-9]{3}(?![0-9a-z])/gi)?.map(value=>value.slice(-6))??[];

// Current-turn intent directions, with negated mentions (不看短线) removed.
function directions(text){
  const out=new Set();
  for(const [re,name] of [[styleLong,'detail'],[styleShort,'brief'],[horizonLong,'long'],[horizonShort,'short']]) if(re.test(text))out.add(name);
  for(const m of text.matchAll(negated)){
    const word=m[1];
    if(styleLong.test(word))out.delete('detail');
    else if(styleShort.test(word))out.delete('brief');
    else if(horizonLong.test(word))out.delete('long');
    else out.delete('short');
  }
  return out;
}

// Only fixed labels and stock identifiers leave the extractor. Never copy a clause.
function extract(question){
  const slots=new Map();
  for(const part of question.split(/[，,。；;！!、\n]/)){
    const clause=part.trim();
    const term=clause.match(/^(?:请记住[：:]?\s*)?我(?:更)?(?:偏好|喜欢|倾向于)(短线|波段|长线|中线|长期|短期)(?:交易|投资|操作)?$/);
    if(term)slots.set('horizon','研究周期偏好：'+term[1]);
    const format=clause.match(/^(?:以后)?(?:请|我偏好|我喜欢)(简短|简洁|详细|简明)(?:地)?(?:回答|回复|分析)$/);
    if(format)slots.set('style','回答偏好：'+format[1]);
    if(/@|编号|客户|密码|验证码|手机|电话|账号|账户|身份证|密钥|口令|银行卡|token|secret|password/i.test(clause))continue;
    const topics=aliases.map(re=>clause.match(re)?.[0]).filter(Boolean);
    if(!topics.length&&!research.test(clause))continue;
    for(const code of codes(clause).slice(0,2)){
      const [before,after]=clause.split(code);
      if(!/(?:^|分析|复盘|看看|研究|股票|个股|代码|关注)(?:一下)?[：:\s]*(?:sh|sz|bj)?$/i.test(before))continue;
      if(!/^(?:$|\s|的|走势|股价|趋势|风险|业绩|财报|如何|怎么样|[？?]|成交量|量能|估值|分析|复盘|基本面|技术面)/.test(after))continue;
      if(slots.size<6)slots.set('stock:'+code,'曾研究：'+[code,...topics].join(' '));
    }
  }
  return slots;
}

export async function remember(client,task){
  const slots=extract(String(task.input.question));
  if(!slots.size)return;
  const owner=task.owner_id;
  // Serialize with settings changes. Compare database timestamps at full precision,
  // not JS dates: a late completion cannot undo a clear or a newer preference.
  const consent=await client.query(`SELECT 1 FROM recall_settings s JOIN agent_tasks t ON t.owner_id=s.owner_id
    WHERE s.owner_id=$1 AND t.id=$2 AND s.enabled AND t.created_at>s.updated_at FOR UPDATE OF s`,[owner,task.id]);
  if(!consent.rowCount)return;
  await client.query('DELETE FROM recall_items WHERE owner_id=$1 AND expires_at<=now()',[owner]);
  for(const [slot,body] of slots){
    const episode=slot.startsWith('stock:');
    await client.query(`INSERT INTO recall_items(id,owner_id,slot,kind,body,updated_at,expires_at)
      SELECT $1,$2,$3,$4,$5,created_at,now()+$6::interval FROM agent_tasks WHERE id=$7 AND owner_id=$2
      ON CONFLICT(owner_id,slot) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at,expires_at=excluded.expires_at
      WHERE recall_items.updated_at<excluded.updated_at`,[randomUUID(),owner,slot,episode?'episode':'preference',body,episode?'30 days':'180 days',task.id]);
  }
  await client.query(`DELETE FROM recall_items WHERE owner_id=$1 AND id IN
    (SELECT id FROM recall_items WHERE owner_id=$1 ORDER BY kind DESC,updated_at DESC,id OFFSET 40)`,[owner]);
}

export async function recall(db,task,manual){
  const {enabled,items}=await snapshot(db,task.owner_id);
  if(!enabled)return [];
  const question=String(task.input.question),query=question+' '+(task.input.symbol??'');
  const symbols=codes(query),current=extract(question);
  function score({kind,text}){
    const matches=aliases.filter(re=>re.test(text)&&re.test(query)).length;
    if(kind==='preference'){
      const dirs=directions(query);
      if(style.test(text)){
        const brief=styleShort.test(text);
        const opposite=brief?dirs.has('detail'):dirs.has('brief');
        if(style.test(manual)||current.has('style')||opposite)return 0;
        return 6;
      }
      if(horizon.test(text)){
        const brief=horizonShort.test(text),long=horizonLong.test(text);
        const opposite=brief?dirs.has('long'):long?dirs.has('short'):false;
        if(horizon.test(manual)||current.has('horizon')||opposite)return 0;
      }
      return symbols.length||research.test(query)||horizon.test(query)||aliases.some(re=>re.test(query))?5:0;
    }
    if(symbols.length)return symbols.some(code=>text.includes(code))?4+matches:0;
    return matches;
  }
  const ranked=items.map(item=>({text:item.text,score:score(item)})).filter(row=>row.score>0).sort((a,b)=>b.score-a.score);
  const result=[];
  for(const {text} of ranked){
    if(JSON.stringify([...result,text]).length<=480)result.push(text);
    if(result.length===5)break;
  }
  return result;
}
