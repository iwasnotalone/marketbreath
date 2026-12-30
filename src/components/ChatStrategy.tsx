import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {Button} from './ui/controls';
import {api} from '../research';
import './chat-strategy.css';
import {pricePlan,stockCode} from '../pricePlan';

type Operand={kind:string;name?:string;period?:number;value?:number;lag?:number};
type Condition={left:Operand;op:string;right:Operand;multiplier:number};
type Group={match:'all'|'any';conditions:Condition[]};
type Spec={name:string;symbol:string;assetType?:'stock'|'index'|'etf'|'lof';exchange?:'sh'|'sz';entry:Group;exit:Group;positionPct:number;stopLossPct:number|null;takeProfitPct:number|null;maxHoldingBars:number|null;timing:string;riskTiming:string;rationale:string;assumptions:string[];unresolved:string[]};
const names:Record<string,string>={open:'开盘价',high:'最高价',low:'最低价',close:'收盘价',volume:'当日成交量',j:'KDJ J 值'};
const ops:Record<string,string>={gt:'大于',gte:'大于等于',lt:'小于',lte:'小于等于',cross_above:'向上突破',cross_below:'向下跌破'};
const operand=(v:Operand)=>{const label=v.kind==='field'?names[v.name||'']:v.kind==='sma'?`MA${v.period}`:v.kind==='volume_mean'?`前 ${v.period} 日均量（不含当日）`:String(v.value);return v.lag?`${v.lag===1?'上一交易日':`前 ${v.lag} 个交易日`}的${label}`:label;};

type Options = {symbol?:string; userId:string; conversationId:string; modelProvider:string; context:string};
type Guidance = {reason:string; questions:string[]};
type Session = {
  months?:number; active:boolean; description:string; last?:string; spec?:Spec; guidance?:Guidance;
  provider?:string; saved?:string; parentId?:string; retry?:'draft'|'save';
};
function restore(key:string):Session {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (typeof data?.description === 'string' && typeof data.active === 'boolean') return data;
  } catch { /* Storage may be disabled. */ }
  return {active:false, description:''};
}

function rules(group:Group) {
  return group.conditions.map(c => `${operand(c.left)} ${ops[c.op]} ${operand(c.right)}${c.multiplier !== 1 && c.multiplier != null ? ` × ${c.multiplier}` : ''}`)
    .join(group.match === 'all' ? '，且 ' : '，或 ');
}
function Draft({spec:s}:{spec:Spec}) {
  const risk = [s.stopLossPct && `止损 ${s.stopLossPct}%`, s.takeProfitPct && `止盈 ${s.takeProfitPct}%`,
    s.maxHoldingBars && `最多持有 ${s.maxHoldingBars} 个有效交易日`].filter(Boolean).join(' · ');
  return <div className="chat-strategy-rules">
    <strong>{s.name} · {s.exchange?.toUpperCase()} {s.symbol}{s.assetType === 'index' && '（指数模拟）'}</strong>
    {!s.symbol && <div>未选择股票，请直接回复六位股票代码。草稿已暂存，未回测。</div>}
    <div>买入：{rules(s.entry)}，仓位为账户权益的 {s.positionPct}%</div>
    <div>卖出：{rules(s.exit) || '按下方风控条件退出'}</div>
    <div>风控：{risk || '未额外设置百分比风控或期限，按卖出条件退出'}</div>
    <div className="muted">收盘确认，下一可交易日开盘执行。跳空可能扩大亏损。</div>
    {!!s.assumptions?.length && <div>假设：{s.assumptions.join('；')}</div>}
  </div>;
}

export function localStrategies(userId:string){
  const rows:{id:string;title:string}[]=[];
  try {
    for(const key of Object.keys(sessionStorage)){
      if(!key.startsWith('chat-strategy:v1:['))continue;
      const [owner,id]=JSON.parse(key.slice('chat-strategy:v1:'.length));
      if(owner!==userId||!/^[a-f0-9-]{36}$/i.test(id))continue;
      const data=restore(key);
      if(data.description)rows.push({id,title:'策略 · '+(data.spec?.name||data.description).slice(0,38)});
    }
  }catch { /* Storage unavailable. */ }
  return rows;
}
export function useChatStrategy({userId,conversationId,modelProvider,context,symbol}:Options) {
  const key = `chat-strategy:v1:${JSON.stringify([userId,conversationId])}`;
  const [state,setState] = useState(() => restore(key));
  const [pending,setPending] = useState<'draft'|'save'>();
  const request = useRef<symbol | null>(null);
  const current = useRef(state);
  useLayoutEffect(() => {
    current.current = restore(key);
    setState(current.current);
    setPending(undefined);
    return () => { request.current = null; };
  },[key]);

  function update(next:Session) {
    current.current = next;
    setState(next);
    try { sessionStorage.setItem(key,JSON.stringify(next)); } catch { /* Keep working in memory. */ }
  }
  function exit() {
    if(request.current)return;
    request.current = null;
    setPending(undefined);
    update({...current.current,active:false});
  }
  function start(text?:string) {
    if (request.current) return;
    const prior = current.current;
    const seed = text?.trim();
    if(seed){void submit(seed);return;}
    update({...prior,active:true});
  }

  async function run(action:'draft'|'save', data:Session) {
    if (request.current) return;
    const token = request.current = Symbol();
    setPending(action);
    // Interrupted requests can be resumed explicitly, never replayed on mount.
    update({...data,retry:action});
    const common = {description:data.description,modelProvider:data.provider};
    try {
      if (action === 'save') {
        const version = await api<{id:string}>('/api/ai-strategies/versions',{
          ...common,spec:data.spec,parentId:data.parentId ?? null,
        });
        if (!version.id) throw Error();
        const complete={...data,saved:version.id,retry:undefined};
        if (request.current === token) update(complete);
        else if(restore(key).description===data.description)sessionStorage.setItem(key,JSON.stringify(complete));
      } else {
        const {spec,guidance} = await api<{spec?:Spec;guidance?:Guidance}>('/api/ai-strategies/draft',{
          ...common,chat:true,previousSpec:data.spec,
        });
        if (!spec && !guidance) throw Error();
        if (request.current === token) update({...data,spec:spec ?? data.spec,guidance,retry:undefined});
      }
    } catch {
      // Keep the exact request and last good draft. Never render transport errors.
    } finally {
      if (request.current === token) {
        request.current = null;
        setPending(undefined);
      }
    }
  }
  async function submit(text:string) {
    const last = text.trim();
    if (!last || request.current) return;
    const prior = current.current;
    const plan = pricePlan(last, prior.spec?.symbol || symbol);
    if (plan && (!prior.spec || prior.guidance || !prior.spec.symbol)) {
      const {months,...spec}=plan;
      update({active:true,last,description:last,provider:modelProvider,spec,months});
      return;
    }
    if (prior.spec && !prior.spec.symbol) {
      const code=last.replace(/^股票(?:代码)?[：:]?\s*/, '');
      if(!stockCode.test(code)) {
        update({...prior,last,guidance:{reason:'草稿已保留。',questions:['请先输入六位沪深股票代码，再修改规则。']}});
        return;
      }
      update({...prior,last,guidance:undefined,description:`${prior.description}\n股票代码：${code}`,spec:{...prior.spec,symbol:code,exchange:/^6/.test(code)?'sh':'sz'}});
      return;
    }
    const history = prior.description || context.trim().slice(-1500);
    const question = prior.guidance?.questions?.join('；');
    const prefix = [history,question && `待确认：${question}`].filter(Boolean).join('\n');
    const description = `${prefix ? `${prefix}\n` : ''}用户：${last}`.slice(-6000);
    await run('draft',{active:true,description,last,provider:modelProvider,months:prior.months,spec:prior.spec,parentId:prior.saved ?? prior.parentId});
  }

  const {active,spec,guidance,retry,saved} = state;
  const busy = !!pending;
  const unresolved = spec?.unresolved || [];
  const previous = guidance || retry === 'draft' || pending === 'draft';
  const content:ReactNode = active ? <section className="chat-strategy" aria-label="个人策略">
    <div className="chat-strategy-row"><strong>个人策略</strong>
      <Button type="button" className="refresh" disabled={busy} onClick={exit}>退出策略</Button></div>
    {state.months===3 && <div>回测区间：最近三个月（未回测）</div>}
    {state.last && <div className="chat-strategy-user">{state.last}</div>}
    {spec && (previous ? <details><summary>查看上次草稿</summary><Draft spec={spec}/></details> : <Draft spec={spec}/>)}
    <div aria-live="polite">
      {pending ? (pending === 'save' ? '正在保存策略…' : '正在整理交易规则…') : retry === 'draft' ?
        <div className="chat-strategy-row">暂时没能生成草稿，已保留你的输入。
          <Button type="button" className="refresh" onClick={()=>void run('draft',state)}>重试</Button></div> : <>
        {guidance && <div>{guidance.reason} {guidance.questions?.join(' ')}</div>}
        {!!unresolved.length && <div>以下规则还不明确或暂不支持，暂不能保存：{unresolved.join('；')}。请在对话中补充或调整。</div>}
        {!guidance && !spec && '想交易哪个标的？先说说你通常在什么情况下买入。'}
        {saved && !guidance && <div>策略已保存。<a href={`/analysis?workspace=strategy&version=${encodeURIComponent(saved)}${state.months===3?'&months=3':''}`}>去回测</a></div>}
        {spec?.symbol && !guidance && !unresolved.length && !saved && <div className="chat-strategy-row">
          <span>{retry === 'save' ? '未能确认保存结果，请先核对版本再重试。' : '可以继续修改，确认无误后再保存。'}</span>
          <Button type="button" className="primary" onClick={()=>void run('save',state)}>保存策略</Button>
        </div>}
      </>}
    </div>
  </section> : null;
  return {active,busy,content,submit,start,exit};
}
