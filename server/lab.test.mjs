import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {checkScriptSyntax,createLab,runLab,loadAuth,parseRouting,parseScript,normaliseResult,dataSnapshot,readSnapshot,codeHash,LAB_LIMITS,ROUTING_PROMPT,SCRIPT_PROMPT} from './lab.mjs';

// --------------------------------------------------------------------------- #
// 测试替身：内存会话存储 + 可编程模型回答 + 可编程沙箱
// --------------------------------------------------------------------------- #

function memoryStore(){
  const conversations=new Map();
  const steps=new Map();
  return {
    conversations,steps,
    async create(owner,payload){
      const id=randomUUID();
      conversations.set(id,{...structuredClone(payload),id,ownerId:owner,step:0});
      return id;
    },
    async get(id,owner){
      const row=conversations.get(id);
      return row&&row.ownerId===owner?structuredClone(row):null;
    },
    // 与生产存储同一契约：只有 step 未变才写入，并把 newSteps 追加到 lab_steps。
    async update(id,owner,expectedStep,payload){
      const row=conversations.get(id);
      if(!row||row.ownerId!==owner||row.step!==expectedStep)return false;
      const {newSteps,...state}=structuredClone(payload);
      conversations.set(id,{...state,id,ownerId:owner});
      const list=steps.get(id)??[];
      for(const step of newSteps??[])list.push({...step,step:payload.step});
      steps.set(id,list);
      return true;
    },
    async steps(conversationId){return (steps.get(conversationId)??[]).map(x=>structuredClone(x));},
    async append(owner,conversationId,step,payload){
      const list=steps.get(conversationId)??[];
      list.push({...structuredClone(payload),step});
      steps.set(conversationId,list);
    },
  };
}

// 未分类异常在生产会被收成 503；测试里直接抛出，方便定位真正原因。
// 未分类异常在生产会被收成 503；测试里直接抛出，方便定位真正原因（避免「静默 503」掩盖 bug）。
process.env.LAB_STRICT='1';
// Offline tests inject answer(), but the route checks configuration first.
if(process.env.LAB_LIVE_MARKET!=='1')process.env.DEEPSEEK_API_KEY='offline-test-only';
const fakeAuth={requireAuth:(req,_res,next)=>{req.user={id:req.get('user')??'a'};next();},protectWrite:(_req,_res,next)=>next()};

// 默认模型回答与默认沙箱；snapshot 默认返回稳定版本，避免依赖真实 data/ 的缓存抖动。
async function client(t,{answer=async()=>({value:'{"kind":"questions","questions":["时间范围？"]}'}),run=async()=>({ok:true,result:{tables:[],charts:[],summary:'',notes:[],snapshot:{asOf:null},codeHash:null}}),store=memoryStore(),snapshot=()=>({version:'snap-1',files:0,asOf:'2026-12-10',symbols:1,breadth:null,coverage:[{symbol:'000001',name:'平安银行',last:'2026-12-10'}],errors:[]}),limit,dataDir,marketFetcher,audit=()=>{}}={}){
  // dataDir: 默认给一个空临时目录（隔离）；真实沙箱用例显式指向项目 data/。
  const tempDir=mkdtempSync(join(tmpdir(),'lab-test-'));
  const dir=dataDir??tempDir;
  const previous=process.env.DATA_DIR,DIR='DATA_DIR';
  process.env[DIR]=dir;
  const router=createLab({auth:fakeAuth,answer,run,store,snapshot,marketFetcher,audit,...limit?{limit}:{}});
  const app=express();
  app.use(express.json());
  app.use('/api/research/lab',router);
  // 模拟真实应用的错误通道：解析错误 400，其它错误按其 status（默认 500）。
  app.use((err,_req,res,_next)=>res.status(err.type==='entity.parse.failed'?400:err.status??500).json({error:err.type??'error',detail:String(err.message).slice(0,300)}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>{
    server.close();
    if(previous===undefined)delete process.env[DIR];
    else process.env[DIR]=previous;
    rmSync(tempDir,{recursive:true,force:true});
  });
  const call=async(method,path,body,user='a')=>{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/api/research/lab${path}`,{
      method,headers:{'Content-Type':'application/json',user},body:body===undefined?undefined:JSON.stringify(body),
    });
    return [response.status,await response.json()];
  };
  return {call,store,dir};
}

// 执行前会重算 DATA_DIR 的快照版本并比对，所以「快照稳定」的用例要绑定当前目录的真实版本。
const realSnapshot=()=>dataSnapshot(process.env.DATA_DIR||undefined);
const plan={question:'沪深两市涨跌家数是否领先指数一周',universe:'全部沪深A股',period:'2025-08 至 2026-12',methodology:'广度变化率与指数次日收益的秩相关，前复权',outputs:['相关系数表'],limits:['小样本']};
const questions='{"kind":"questions","questions":["想研究哪段时间？","用什么收益口径？"]}';
const planJson=JSON.stringify({kind:'plan',plan});
const market={symbols:['600036','000300.CSI'],start:'2026-01-05',end:'2026-12-11'};
const onlinePlan=JSON.stringify({kind:'plan',plan:{...plan,market}});

test('成交额榜明确指定排名数和指数，不允许用普通清单替代',()=>{
  const ranked={...market,turnoverTop:500,symbols:['000300.CSI']};
  const parse=patch=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,market:{...ranked,...patch}}}));
  assert.deepEqual(parse({}).plan.market,ranked);
  for(const invalid of [{turnoverTop:501},{turnoverTop:0},{symbols:['600036']},{start:'2020-01-01'}]){
    assert.throws(()=>parse(invalid));
  }
});

test('联网清单拒绝任意地址、重复标的及日期倒置',()=>{
  for(const invalid of [{symbols:['https://example.org']},{symbols:['600036','600036']},{start:'2026-12-12'}]){
    assert.throws(()=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,market:{...market,...invalid}}})));
  }
});

test('只在确认后联网，拉取失败时保留未确认方案，重试成功后使用独立快照',async t=>{
  let attempts=0;
  const {call,store}=await client(t,{answer:async()=>({value:onlinePlan}),marketFetcher:async(request,dir)=>{
    assert.deepEqual(request,market);
    if(++attempts===1)throw Object.assign(new Error('行情源暂不可用'),{status:502});
    mkdirSync(join(dir,'research-cache'));
    writeFileSync(join(dir,'research-cache','600036-20260105-20261211.json'),JSON.stringify({symbol:'600036',rows:[{date:market.start}]}));
    writeFileSync(join(dir,'csi-300.json'),JSON.stringify({metadata:{code:'000300'},records:[{date:market.start}]}));
  }});
  const id=await openConversation(call);
  const post=(action,body)=>call('POST',`/conversations/${id}/${action}`,body);
  await post('messages',{message:'回测招商银行'});
  assert.equal(attempts,0);
  assert.equal((await post('confirm',{confirm:true}))[0],502);
  assert.equal(store.conversations.get(id).plan.confirmed,false);
  assert.equal((await post('confirm',{confirm:true}))[0],200);
  assert.ok(store.conversations.get(id).plan.marketId);
  await post('confirm',{confirm:true});
  assert.equal(attempts,2);
});

test('实网：空目录生成招商银行回测并运行',{skip:process.env.LAB_LIVE_MARKET!=='1',timeout:450000},async t=>{
  const {answerWithModel}=await import('./chat-models.mjs');
  const {call}=await client(t,{run:runLab,answer:async(_owner,provider,messages,signal)=>
    answerWithModel(provider,messages,signal,()=>{},fetch,{maxOutputTokens:8000})});
  const mandate='回测招商银行600036，2026-01-05到2026-12-11，首日开盘5万元整手买入并持有至末日收盘估值，忽略成本，使用前复权模拟。对比沪深300同期收益，列出收益与回撤。条件已齐全，请直接给方案。';
  const [,created]=await call('POST','/conversations',{modelProvider:'deepseek',mandate});
  const post=(action,body={})=>call('POST',`/conversations/${created.conversation.id}/${action}`,body);
  const [,draft]=await post('messages',{message:mandate});
  assert.ok(draft.plan?.market?.symbols.includes('600036'),JSON.stringify(draft));
  assert.ok(draft.plan.market.symbols.includes('000300.CSI'));
  for(const [action,body,status] of [['confirm',{confirm:true},200],['script',{},201],['run',{},201]]){
    const [result,response]=await post(action,body);
    assert.equal(result,status,response.run?.error??JSON.stringify(response).slice(0,500));
    if(action==='run'){
      assert.ok(response.run.snapshot.symbols['600036']);
      assert.ok(response.run.snapshot.symbols['000300.CSI']);
      console.log(response.run.summary);
    }
  }
});
const script='from lab import output\noutput.summary("ok")\n';
const sandboxOk=code=>({ok:true,result:{tables:[],charts:[],summary:'ok',notes:[],snapshot:{asOf:'2026-12-10',source:'x'},codeHash:codeHash(code)}});

async function openConversation(call){
  const [status,body]=await call('POST','/conversations',{modelProvider:'deepseek',mandate:'研究广度与指数的领先关系'});
  assert.equal(status,201);return body.conversation.id;
}

// --------------------------------------------------------------------------- #
// 契约解析
// --------------------------------------------------------------------------- #

test('追问与方案是唯一可接受的模型输出，格式不对一律拒绝且不保存',async()=>{
  assert.deepEqual(parseRouting(`\`\`\`json\n${questions}\n\`\`\``),{kind:'questions',questions:['想研究哪段时间？','用什么收益口径？']});
  assert.equal(parseRouting(planJson).kind,'plan');
  for(const bad of ['不是 JSON','{"kind":"questions","questions":[]}',
    '{"kind":"questions","questions":["a","b","c"]}','{"kind":"plan","plan":{"question":"太短"}}',
    '{"kind":"plan","plan":{}}','{"kind":"plan","plan":{...},"extra":1}','{"kind":"other"}','']){
    assert.throws(()=>parseRouting(bad),error=>error.status===502,`应拒绝：${bad}`);
  }
  // 代码出现在方案里（违反「方案不含代码」）也要拒绝。
  assert.throws(()=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,methodology:'用 output.table(load_bars("000001")) 输出'}})),error=>error.status===502);
  assert.throws(()=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,methodology:'见 ```py\nimport math\n```'}})),error=>error.status===502);
});

test('脚本只剥代码块外壳，不做自动修复，并限制体积',()=>{
  assert.equal(parseScript('```python\nx = 1\n```'),'x = 1\n');
  assert.equal(parseScript('  x = 1  '),'x = 1\n');
  assert.throws(()=>parseScript('   '),error=>error.status===502);
  assert.throws(()=>parseScript('x'.repeat(LAB_LIMITS.maxCodeBytes+1)),error=>error.status===502);
});

test('dataSnapshot 随缓存变化，Python 与 Node 的 sha256 一致',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lab-snap-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'research-cache'));
  const empty=dataSnapshot(dir).version;
  writeFileSync(join(dir,'research-cache','000001-2026-01-05-2026-01-06-2026-01-06.json'),JSON.stringify({symbol:'000001',name:'平安银行',rows:[{date:'2026-01-05'},{date:'2026-01-06'}]}));
  const filled=dataSnapshot(dir);
  assert.notEqual(filled.version,empty);
  assert.equal(filled.version,dataSnapshot(dir).version);
  writeFileSync(join(dir,'csi-300.json'),JSON.stringify({metadata:{code:'000300'},records:[{date:'2026-01-06'}]}));
  assert.notEqual(filled.version,dataSnapshot(dir).version);
  assert.equal(readSnapshot(dir).indices[0].symbol,'000300.CSI');
  const summary=readSnapshot(dir);
  assert.equal(summary.symbols,1);assert.equal(summary.asOf,'2026-01-06');
  assert.equal(summary.coverage[0].symbol,'000001');
  // 与 Python 的 hashlib.sha256(code.encode('utf-8')) 对齐：哈希绑定两端必须一致。
  assert.equal(codeHash('中文\nx = 1\n'),createHash('sha256').update('中文\nx = 1\n','utf8').digest('hex'));
});

test('结果瘦身如实截断并标注，不补值',()=>{
  const result=normaliseResult({
    tables:[{title:'大表',rows:Array.from({length:1200},(_,i)=>({i}))}],
    charts:[{x:Array.from({length:1500},(_,i)=>i),y:Array.from({length:1500},(_,i)=>i*2)}],
    summary:'结论',notes:[{text:'注意'}],warnings:['原警告'],
  });
  assert.equal(result.tables[0].rows.length,1000);assert.equal(result.tables[0].totalRows,1200);
  assert.equal(result.charts[0].x.length,600);assert.equal(result.charts[0].y.length,600);
  assert.equal(result.charts[0].x[0],0);assert.equal(result.charts[0].x.at(-1),1499);
  assert.deepEqual(result.notes,['注意']);
  assert.ok(result.warnings.some(w=>w.includes('1200'))&&result.warnings.some(w=>w.includes('1500')));
});

// --------------------------------------------------------------------------- #
// 对话：追问 / 方案，绝不执行
// --------------------------------------------------------------------------- #

test('对话只追问或给方案，任何一轮都不执行代码',async t=>{
  let calls=0;
  const {call,store}=await client(t,{answer:async(_owner,_provider,messages)=>{calls++;assert.match(messages[0].content,/questions/);assert.ok(ROUTING_PROMPT.length>100);assert.ok(messages.at(-1).content.startsWith('用户新消息'));return {value:questions};}});
  const id=await openConversation(call);
  const [status,body]=await call('POST',`/conversations/${id}/messages`,{message:'我想知道广度能不能预测指数'});
  assert.equal(status,201);
  assert.equal(body.node,'questions');
  assert.equal(body.questions.length,2);
  assert.equal(calls,1);
  const saved=store.conversations.get(id);
  assert.equal(saved.history.length,2);
  assert.equal(saved.plan,null);
  // 同一 messageId 重复提交不再调用模型。
  const messageId=randomUUID();
  assert.equal((await call('POST',`/conversations/${id}/messages`,{message:'第二句',messageId}))[0],201);
  const [replayStatus,replay]=await call('POST',`/conversations/${id}/messages`,{message:'第二句',messageId});
  assert.equal(replayStatus,200);assert.equal(replay.replay,true);assert.equal(calls,2);
});

test('单段局限和产出按一条保存，保留超过八字的完整内容',async t=>{
  const limits='当前股票池回溯存在幸存者偏差，样本期较短';
  const value=JSON.stringify({kind:'plan',plan:{...plan,limits,outputs:'相关系数表'}});
  const {call,store}=await client(t,{answer:async()=>({value})});
  const id=await openConversation(call);
  const [status,body]=await call('POST',`/conversations/${id}/messages`,{message:'研究广度'});
  assert.equal(status,201,JSON.stringify(body));
  const saved=store.conversations.get(id).plan;
  assert.deepEqual(saved.limits,[limits]);
  assert.deepEqual(saved.outputs,plan.outputs);
});

test('方案列表兼容单段文字后仍校验数量、长度、类型与代码',()=>{
  const parse=fields=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,...fields}})).plan;
  assert.deepEqual(parse({limits:undefined}).limits,[]);
  assert.deepEqual(parse({limits:['甲','乙']}).limits,['甲','乙']);
  for(const limits of [' ','长'.repeat(301),Array(9).fill('甲'),null,{},'output.table(data)']){
    assert.throws(()=>parse({limits}),error=>error.status===502);
  }
  assert.throws(()=>parse({outputs:[]}),error=>error.status===502);
});

test('脚本字符串未闭合或输出截断均不绑定，原方案可再次生成',async t=>{
  const replies=[{value:planJson},{value:'x=1\ny="没有闭合'},{value:'x=1',finishReason:'length'},{value:'x=2'}];
  const {call,store}=await client(t,{snapshot:realSnapshot,answer:async()=>replies.shift()});
  const id=await openConversation(call);
  const post=(action,body={})=>call('POST',`/conversations/${id}/${action}`,body);
  await post('messages',{message:'研究广度'});
  await post('confirm',{confirm:true});
  for(const reason of [/第 2 行字符串未闭合/,/输出上限/]){
    const [status,body]=await post('script');
    assert.equal(status,502);
    assert.match(body.error,reason);
    assert.ok(!store.conversations.get(id).plan.scriptHash);
  }
  assert.equal((await post('script'))[0],201);
});

test('模型输出格式错误时整轮失败，不保存任何方案',async t=>{
  const {call,store}=await client(t,{answer:async()=>({value:'我觉得研究广度比较好'})});
  const id=await openConversation(call);
  const [status,body]=await call('POST',`/conversations/${id}/messages`,{message:'研究广度'});
  assert.equal(status,502);
  assert.match(body.error,/不是合法 JSON/);
  assert.equal(store.conversations.get(id).plan,null);
  assert.equal(store.conversations.get(id).history.length,0);
});

test('用户消息回显脱敏：股票代码打码、代码块隐藏，日期保留',async t=>{
  const {call,store}=await client(t,{answer:async()=>({value:questions})});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'603893 在 2026-12-10 之后 ```py\nimport os\n``` 怎么样？'});
  const content=store.conversations.get(id).history[0].content;
  assert.ok(!content.includes('603893'),content);
  assert.ok(content.includes('60'),content);
  assert.ok(content.includes('2026-12-10'),content);
  assert.ok(!content.includes('import os'),content);
});

// --------------------------------------------------------------------------- #
// 闸门：确认 → 脚本 → 执行
// --------------------------------------------------------------------------- #

test('方案未确认不能生成脚本，未生成脚本不能执行',async t=>{
  let scriptCalls=0,runCalls=0;
  const {call}=await client(t,{answer:async()=>({value:planJson}),run:async()=>{runCalls++;return {ok:true,result:{}};}});
  const id=await openConversation(call);
  const first=await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  assert.equal(first[0],201,JSON.stringify(first[1]));
  const [scriptStatus,scriptBody]=await call('POST',`/conversations/${id}/script`,{});
  assert.equal(scriptStatus,409);assert.match(scriptBody.error,/尚未确认/);
  const [runStatus,runBody]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(runStatus,409);assert.match(runBody.error,/尚未确认/);
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  const [afterConfirm]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(afterConfirm,409);
  assert.equal(runCalls,0);
  void scriptCalls;
});

test('完整链路：确认 → 生成脚本 → 执行；代码哈希与快照绑定',async t=>{
  let runArgs;
  const {call,store}=await client(t,{
    snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),
    answer:async(_o,p,messages)=>messages[0].content.includes('受控沙箱')?{value:'```python\n'+script+'```'}:{value:planJson},
    run:async(code,options)=>{runArgs={code,options};return sandboxOk(code);},
  });
  const id=await openConversation(call);
  const first=await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  assert.equal(first[0],201,JSON.stringify(first[1]));
  const [,proposed]=await call('GET',`/conversations/${id}`);
  assert.equal(proposed.conversation.plan.confirmed,false);

  const [confirmStatus,confirmed]=await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  assert.equal(confirmStatus,200);assert.equal(confirmed.plan.confirmed,true);assert.equal(confirmed.plan.status,'confirmed');

  const [scriptStatus,scripted]=await call('POST',`/conversations/${id}/script`,{});
  assert.equal(scriptStatus,201);
  assert.equal(scripted.script,script);
  assert.equal(scripted.codeHash,codeHash(script));
  const saved=store.conversations.get(id).plan;
  assert.equal(saved.scriptHash,codeHash(script));
  assert.equal(saved.snapshotVersion,realSnapshot().version);
  // 脚本生成后不能再改确认状态，且不能重复生成（方案已绑定）。
  assert.equal((await call('POST',`/conversations/${id}/confirm`,{confirm:false}))[0],409);
  assert.equal((await call('POST',`/conversations/${id}/script`,{}))[0],409);

  const [runStatus,ran]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(runStatus,201);
  assert.equal(ran.run.ok,true);
  assert.equal(ran.run.codeHash,codeHash(script));
  assert.equal(ran.run.snapshotVersion,realSnapshot().version);
  assert.equal(typeof ran.run.id,'string');
  assert.equal(ran.run.durationMs>=0,true);
  // 执行选项必须带上 DATA_DIR：沙箱与快照绑定读的是同一个目录。
  assert.equal(runArgs.options.timeout,300);
  assert.equal(runArgs.options.directory,process.env.DATA_DIR);
  assert.equal(runArgs.code,script);
  // 只按方案绑定的脚本执行，不接受请求体里的代码。
  const [forged]=await call('POST',`/conversations/${id}/run`,{code:'from lab import output\noutput.summary("forged")'});
  assert.equal(forged,201);
  const runs=(await call('GET',`/conversations/${id}/runs`))[1];
  assert.equal(runs.runs.length,2);
  assert.deepEqual(runs.runs.map(run=>run.codeHash),Array(2).fill(codeHash(script)));
});

test('脚本哈希被篡改或快照变化时拒绝执行，绝不换一份执行',async t=>{
  let runs=0;
  const {call,store}=await client(t,{snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:script}:{value:planJson},run:async(code)=>{runs++;return sandboxOk(code);}});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  await call('POST',`/conversations/${id}/script`,{});
  const plan=store.conversations.get(id).plan;
  store.conversations.set(id,{...store.conversations.get(id),plan:{...plan,script:plan.script+'output.summary("tampered")\n'}});
  const [tamperedStatus,tampered]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(tamperedStatus,409);assert.match(tampered.error,/哈希不一致/);
  assert.equal(runs,0);
});

test('快照不一致时拒绝执行',async t=>{
  let runs=0;
  const {call,store}=await client(t,{snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:script}:{value:planJson},run:async(code)=>{runs++;return sandboxOk(code);}});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  const [scriptStatus]=await call('POST',`/conversations/${id}/script`,{});
  assert.equal(scriptStatus,201);
  // 模拟：执行时数据目录已经换成另一版缓存（版本号与生成脚本时不一致）。
  const plan=store.conversations.get(id).plan;
  store.conversations.set(id,{...store.conversations.get(id),plan:{...plan,snapshotVersion:'stale'}});
  const [status,body]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(status,409);assert.match(body.error,/数据快照/);
  assert.equal(runs,0);
});

test('沙箱报错与超时如实返回 422，并记录在会话里',async t=>{
  const outputs=[{ok:false,error:'脚本执行超时（60 秒），已终止'},{ok:false,error:'ValueError: 000002：行情缓存中没有找到该股票的可用日线数据'}];
  const {call}=await client(t,{snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:script}:{value:planJson},run:async()=>outputs.shift()});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  await call('POST',`/conversations/${id}/script`,{});
  for(const expected of ['超时','000002']){
    const [status,body]=await call('POST',`/conversations/${id}/run`,{});
    assert.equal(status,422);
    assert.equal(body.run.ok,false);
    assert.ok(body.run.error.includes(expected),body.run.error);
    assert.equal(body.run.codeHash,codeHash(script));
  }
  const runs=(await call('GET',`/conversations/${id}/runs`))[1];
  assert.equal(runs.runs.length,2);
  assert.ok(runs.runs.every(run=>run.ok===false));
});

test('沙箱回报的哈希与绑定不一致时丢弃结果（502）',async t=>{
  const {call}=await client(t,{snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:script}:{value:planJson},run:async()=>({ok:true,result:{tables:[],charts:[],summary:'x',notes:[],snapshot:{},codeHash:'0'.repeat(64)}})});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  await call('POST',`/conversations/${id}/script`,{});
  const [status,body]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(status,502);assert.match(body.error,/哈希/);
});

test('执行器不可用返回 503，而不是伪造结果',async t=>{
  const {call}=await client(t,{snapshot:()=>({version:realSnapshot().version,files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:script}:{value:planJson},run:async()=>{throw Object.assign(new Error('spawn python ENOENT'),{code:'ENOENT'});}});
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  await call('POST',`/conversations/${id}/script`,{});
  const [status,body]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(status,503);
  assert.ok(!/ENOENT/.test(body.error),'不应把内部错误泄露给前端');
});

test('修改已确认方案时隔离内部状态，回传旧字段也不能跳过重新确认',async t=>{
  const echoed={status:'scripted',confirmed:true,confirmedAt:'old',scriptHash:'old',snapshotVersion:'old'};
  const answers=[planJson,JSON.stringify({kind:'plan',plan:{...plan,market,...echoed}})];
  const prompts=[];
  const {call}=await client(t,{answer:async(_o,_p,messages)=>{
    prompts.push(JSON.stringify(messages));
    return {value:answers.shift()};
  }});
  const id=await openConversation(call);
  const post=(action,body)=>call('POST',`/conversations/${id}/${action}`,body);
  await post('messages',{message:'研究广度'});
  await post('confirm',{confirm:true});
  const [status,body]=await post('messages',{message:'修改基准'});
  assert.equal(status,201,JSON.stringify(body));
  for(const key of Object.keys(echoed))assert.ok(!prompts[1].includes(key),key);
  assert.deepEqual(body.plan.market,market);
  assert.equal(body.plan.confirmed,false);
  assert.equal(body.plan.confirmedAt,null);
  assert.equal(body.plan.status,'proposed');
  assert.equal(body.plan.scriptHash,null);
  assert.equal(body.plan.snapshotVersion,'snap-1');
  assert.equal((await post('script',{}))[0],409);
  for(const extra of [{script:'x=1'},{unknown:true}]){
    assert.throws(()=>parseRouting(JSON.stringify({kind:'plan',plan:{...plan,...echoed,...extra}})));
  }
});

test('拒绝方案后不能生成脚本；模型给出新方案时旧方案的确认状态作废',async t=>{
  const revised={...plan,question:'改：广度变化与指数次日收益是否同向'};
  const answers=[planJson,JSON.stringify({kind:'plan',plan:revised})];
  const {call,store}=await client(t,{answer:async()=>({value:answers.shift()})});
  const id=await openConversation(call);
  const proposed=await call('POST',`/conversations/${id}/messages`,{message:'研究广度与指数'});
  assert.equal(proposed[0],201,JSON.stringify(proposed[1]));
  const confirmed=await call('POST',`/conversations/${id}/confirm`,{confirm:false});
  assert.equal(confirmed[0],200,JSON.stringify(confirmed[1]));
  const rejected=confirmed[1];
  assert.equal(rejected.plan.confirmed,false);assert.equal(rejected.plan.status,'rejected');
  assert.equal((await call('POST',`/conversations/${id}/script`,{}))[0],409);
  // 模型改方案后必须重新确认：新的 proposed 方案不继承任何确认状态，也还不能生成脚本。
  assert.equal((await call('POST',`/conversations/${id}/messages`,{message:'改一下口径'}))[0],201);
  const plan2=store.conversations.get(id).plan;
  assert.equal(plan2.question,revised.question);
  assert.equal(plan2.confirmed,false);assert.equal(plan2.status,'proposed');assert.equal(plan2.scriptHash,null);
  assert.equal((await call('POST',`/conversations/${id}/script`,{}))[0],409);
});

// --------------------------------------------------------------------------- #
// 鉴权、租户隔离与限流
// --------------------------------------------------------------------------- #

test('别人的会话一律 404，不区分不存在与无权限',async t=>{
  const {call}=await client(t,{answer:async()=>({value:questions})});
  const id=await openConversation(call);
  const foreign=await call('GET',`/conversations/${id}`,undefined,'b');
  assert.equal(foreign[0],404,JSON.stringify(foreign[1]));
  const peek=await call('POST',`/conversations/${id}/messages`,{message:'偷看'},'b');
  assert.equal(peek[0],404,'peek '+JSON.stringify(peek[1]));
  const peekConfirm=await call('POST',`/conversations/${id}/confirm`,{confirm:true},'b');
  assert.equal(peekConfirm[0],404,'confirm '+JSON.stringify(peekConfirm[1]));
  const peekScript=await call('POST',`/conversations/${id}/script`,{},'b');
  assert.equal(peekScript[0],404,'script '+JSON.stringify(peekScript[1]));
  const peekRun=await call('POST',`/conversations/${id}/run`,{},'b');
  assert.equal(peekRun[0],404,'run '+JSON.stringify(peekRun[1]));
  const peekRuns=await call('GET',`/conversations/${id}/runs`,undefined,'b');
  assert.equal(peekRuns[0],404,'runs '+JSON.stringify(peekRuns[1]));
  // 本用户自己的限流额度没有被别人的请求消耗，也没有被别人的 404 影响。
  assert.equal((await call('GET',`/conversations/${id}`,undefined,'a'))[0],200);
  assert.equal((await call('GET',`/conversations/${randomUUID()}`,undefined,'a'))[0],404);
  // 非法 id 在消耗额度前就 400。
  const badId=await call('GET','/conversations/not-a-uuid',undefined,'b');
  assert.equal(badId[0],400,JSON.stringify(badId[1]));
});

test('请求体严格校验：多余字段与非 UUID 会话被拒绝',async t=>{
  const {call}=await client(t,{});
  assert.equal((await call('POST','/conversations',{modelProvider:'deepseek',mandate:'研究广度',extra:1}))[0],400);
  assert.equal((await call('POST','/conversations',{modelProvider:'other',mandate:'研究广度'}))[0],400);
  assert.equal((await call('POST','/conversations',{modelProvider:'deepseek',mandate:'短'}))[0],400);
  assert.equal((await call('GET','/conversations/not-a-uuid'))[0],400);
  const id=await openConversation(call);
  assert.equal((await call('POST',`/conversations/${id}/messages`,{message:'x',extra:true}))[0],400);
  const badConfirm=await call('POST',`/conversations/${id}/confirm`,{confirm:'yes'});
  assert.equal(badConfirm[0],400,JSON.stringify(badConfirm[1]));
});

test('每个账号限流，且限流器失败时拒绝而不是放行',async t=>{
  let now=0;
  const {call}=await client(t,{answer:async()=>({value:questions}),snapshot:()=>({version:'snap-1',files:0,asOf:null,symbols:0,breadth:null,coverage:[],errors:[]}),limit:(()=>{const buckets=new Map();return (key,limit,seconds)=>{const entry=buckets.get(key)??{count:0,until:now+seconds*1000};buckets.set(key,entry);return ++entry.count<=limit;};})()});
  const id=await openConversation(call);
  for(let i=0;i<LAB_LIMITS.maxMessages;i++)assert.equal((await call('POST',`/conversations/${id}/messages`,{message:`第${i}问`}))[0],201);
  const [limited]=await call('POST',`/conversations/${id}/messages`,{message:'再来一次'});
  assert.equal(limited,429);
  // 另一个账号没有自己的会话，也看不到这个会话：404 且不消耗本账号额度。
  assert.equal((await call('GET',`/conversations/${id}`,undefined,'b'))[0],404);
  // 限流器抛错必须表现为「拒绝」：生产下发 503；严格模式下直接抛出（永远不能放行）。
  const failing=await client(t,{answer:async()=>({value:questions}),limit:async()=>{throw new Error('Redis unavailable');}});
  const [status,body]=await failing.call('POST','/conversations',{modelProvider:'deepseek',mandate:'研究广度'});
  assert.ok(status>=500,`限流失败必须拒绝，实际 ${status}`);
  assert.notEqual(status,201);
});

test('并发同一账号请求返回 409，不并发写同一会话',async t=>{
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const {call}=await client(t,{answer:async()=>{await gate;return {value:questions};}});
  const id=await openConversation(call);
  const first=call('POST',`/conversations/${id}/messages`,{message:'第一个'});
  await new Promise(resolve=>setTimeout(resolve,50));
  const [status,body]=await call('POST',`/conversations/${id}/messages`,{message:'第二个'});
  assert.equal(status,409);assert.match(body.error,/处理中/);
  release();
  assert.equal((await first)[0],201);
});

async function seededRun({call,store},owner,fields={}){
  const id=await store.create(owner,{history:[],plan:{...plan,confirmed:true,script,scriptHash:codeHash(script),snapshotVersion:realSnapshot().version,...fields}});
  return ()=>call('POST',`/conversations/${id}/run`,{},owner);
}

test('校验后行情被替换时拒绝启动，不写入运行记录',async t=>{
  const c=await client(t,{run:(code,options)=>{
    writeFileSync(join(options.directory,'breadth-year.json'),'{ }');
    return runLab(code,options);
  }});
  writeFileSync(join(c.dir,'breadth-year.json'),'{}');
  const run=await seededRun(c,'a',{script:'print(1)',scriptHash:codeHash('print(1)')});
  const [status,body]=await run();
  assert.equal(status,409);
  assert.match(body.error,/快照/);
  assert.deepEqual([...c.store.conversations.values()][0].history,[]);
});

test('系统隔离失败返回脱敏 503，不当作脚本错误',async t=>{
  const c=await client(t,{run:async()=>({ok:false,errorCode:'ISOLATION_UNAVAILABLE',error:'private-path'})});
  const run=await seededRun(c,'a');
  const [status,body]=await run();
  assert.equal(status,503);
  assert.doesNotMatch(JSON.stringify(body),/private-path/);
  assert.deepEqual([...c.store.conversations.values()][0].history,[]);
});

test('跨路由跨账号最多两个运行，超额不启动，异常和成功均释放名额',{timeout:5000},async t=>{
  const hold=Promise.withResolvers(),ready=Promise.withResolvers(),events=[];
  let count=0;
  const options={audit:event=>events.push(event),run:async code=>{
    const n=++count;
    if(n===2)ready.resolve();
    if(n<=2)await hold.promise;
    if(n===1)throw Object.assign(new Error('private-path'),{status:503});
    return sandboxOk(code);
  }};
  const a=await client(t,options),b=await client(t,{...options,dataDir:a.dir});
  const one=await seededRun(a,'one'),two=await seededRun(b,'two'),three=await seededRun(b,'three');
  const pending=[one(),two()];
  try{
    await ready.promise;
    assert.equal((await three())[0],429);
    assert.equal(count,2);
  }finally{hold.resolve();await Promise.all(pending);}
  const results=await Promise.all(pending);
  assert.deepEqual(results.map(r=>r[0]).sort(),[201,503]);
  assert.doesNotMatch(JSON.stringify(results),/private-path/);
  assert.equal((await three())[0],201);
  assert.deepEqual(events.map(e=>e.outcome).sort(),['error','rejected','success','success']);
});

test('运行审计仅包含任务标识、时间、状态和分类，不含原始内容',async t=>{
  const events=[],outputs=[{ok:false,error:'脚本执行超时（300 秒），已终止'},{ok:false,error:'静态检查失败：private-code'},{ok:false,error:'private-result'},sandboxOk(script)];
  const c=await client(t,{audit:e=>events.push(e),run:async()=>outputs.shift()});
  const run=await seededRun(c,'private-owner');
  for(const status of [422,422,422,201])assert.equal((await run())[0],status);
  assert.deepEqual(events.map(e=>e.outcome),['timeout','rejected','error','success']);
  assert.equal(new Set(events.map(e=>e.taskId)).size,4);
  for(const e of events){
    assert.deepEqual(Object.keys(e).sort(),['at','durationMs','event','outcome','status','taskId']);
    assert.equal(e.event,'lab.run');assert.match(e.taskId,/^[a-f0-9-]{36}$/);
    assert.ok(Number.isFinite(Date.parse(e.at))&&e.durationMs>=0);
  }
});

test('快照根、方案目录和缓存链接均拒绝，不取数也不执行',async t=>{
  let calls=0;
  const c=await client(t,{marketFetcher:async()=>{calls++;},run:async code=>{calls++;return sandboxOk(code);}});
  const root=join(c.dir,'lab-snapshots'),target=join(c.dir,'outside'),marketId=randomUUID();
  mkdirSync(target);
  symlinkSync(target,root,'junction');
  const id=await c.store.create('a',{history:[],plan:{...plan,market}});
  const [status]=await c.call('POST',`/conversations/${id}/confirm`,{confirm:true});
  assert.equal(status,409);
  rmSync(root);mkdirSync(root);
  symlinkSync(target,join(root,marketId),'junction');
  const run=await seededRun(c,'a',{marketId});
  assert.equal((await run())[0],409);
  symlinkSync(target,join(c.dir,'research-cache'),'junction');
  for(const fn of [dataSnapshot,readSnapshot])assert.throws(()=>fn(c.dir),{status:409});
  assert.equal(calls,0);
});

test('编译预检异步隔离，运行器不继承密钥，超时不能采信残留输出',async t=>{
  const {dir}=await client(t,{});
  const calls=[];
  const exec=(_python,args,options)=>{
    calls.push({args,options});
    const result=calls.length===1?Promise.resolve({stdout:''}):Promise.reject({killed:true,stdout:JSON.stringify(sandboxOk(script))});
    result.child={stdin:{on(){return this;},end(){}}};
    return result;
  };
  const probe=checkScriptSyntax(script,{exec});
  assert.ok(probe instanceof Promise);
  await probe;
  assert.ok(calls[0].args.includes('-I')&&calls[0].args.includes('-S'));
  assert.ok(calls[0].options.timeout>0&&calls[0].options.timeout<=15000);
  await assert.rejects(runLab(script,{directory:dir,exec}),{status:503,code:'ETIMEDOUT'});
  for(const {options} of calls){
    assert.equal(options.killSignal,'SIGKILL');
    assert.equal(options.env.DEEPSEEK_API_KEY,undefined);
    assert.equal(options.env.DATA_DIR,undefined);
    assert.equal(options.env.PYTHONPATH,undefined);
  }
});

test('运行器超时与限流异常都释放账号锁，审计不泄露异常详情',async t=>{
  let checks=0,runs=0;
  const events=[];
  const c=await client(t,{
    audit:e=>events.push(e),
    limit:async()=>{if(++checks===1)throw Object.assign(new Error('private-redis'),{status:503});return true;},
    run:async code=>{
      if(++runs===1)throw Object.assign(new Error('private-python'),{code:'ETIMEDOUT'});
      return sandboxOk(code);
    },
  });
  const run=await seededRun(c,'private-owner');
  for(const expected of [503,503,201]){
    const [status,body]=await run();
    assert.equal(status,expected);
    assert.doesNotMatch(JSON.stringify(body),/private-/);
  }
  assert.deepEqual(events.map(e=>e.outcome),['error','timeout','success']);
  assert.doesNotMatch(JSON.stringify(events),/private-/);
});

test('会话步数到达上限后拒绝继续对话',async t=>{
  const {call,store}=await client(t,{answer:async()=>({value:questions})});
  const id=await openConversation(call);
  store.conversations.set(id,{...store.conversations.get(id),step:LAB_LIMITS.maxSteps});
  const [status,body]=await call('POST',`/conversations/${id}/messages`,{message:'继续追问'});
  assert.equal(status,409);assert.match(body.error,/上限/);
});

test('两套鉴权都会拒绝未签名、匿名与跨站请求',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lab-auth-'));
  const previous=process.env.DATA_DIR;
  process.env.DATA_DIR=dir;
  t.after(()=>{
    if(previous===undefined)delete process.env.DATA_DIR;
    else process.env.DATA_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  for(const module of ['./auth.mjs','./platform/auth.mjs']){
    const auth=await import(module);
    const app=express();
    app.use(express.json());
    app.use('/api/research/lab',createLab({auth,limit:()=>true}));
    const server=app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    try{
      const url=`http://127.0.0.1:${server.address().port}/api/research/lab/conversations`;
      const body=JSON.stringify({modelProvider:'deepseek',mandate:'研究广度与指数'});
      const post=(headers)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body}).then(async r=>[r.status,await r.json()]);
      // 鉴权顺序与其它研究接口一致：protectWrite（签名/来源）在 requireAuth（登录态）之前。
      for(const [headers,status] of [
        [{},403],                                                        // 未签名
        [{'X-App-Request':'stock-web'},401],                             // 已签名但未登录
        [{'X-App-Request':'stock-web',Origin:'https://other.invalid'},403], // 跨站
        [{'Content-Type':'text/plain','X-App-Request':'stock-web'},403],   // 非 JSON
      ]){
        const [actual,body]=await post(headers);
        assert.equal(actual,status,`${JSON.stringify(headers)} → ${JSON.stringify(body)}`);
      }
      // 未登录请求从不触发模型或执行器：这里没有注入 answer/run，能走到模型就会 503 而不是 401。
      assert.equal((await post({'X-App-Request':'stock-web'}))[1].code,'UNAUTHORIZED');
    }finally{
      server.close();
      await auth.authDb?.close?.();
    }
  }
});

test('loadAuth 在旧版模式下返回本地限流器（undefined 时 createLab 拒绝执行）',async t=>{
  const auth=await loadAuth();
  assert.equal(typeof auth.requireAuth,'function');
  assert.equal(typeof auth.protectWrite,'function');
  assert.equal(auth.rateLimit,undefined,'SQLite 模式下由 createLab 使用本地限流');
  const router=createLab({auth});
  assert.equal(typeof router,'function');
  assert.throws(()=>createLab({}),/requireAuth/);
});

test('提示词把安全边界写死：不列选项、方案不含代码、禁止补数据',()=>{
  assert.ok(ROUTING_PROMPT.includes('最多两个'));
  assert.ok(ROUTING_PROMPT.includes('不得包含代码'));
  assert.ok(SCRIPT_PROMPT.includes('禁止 open'));
  assert.ok(SCRIPT_PROMPT.includes('绝不补零'));
});

// --------------------------------------------------------------------------- #
// 真实沙箱联调：不替换 run，走 scripts/lab_runner.py，验证「脚本真能取数并返回结果」
// --------------------------------------------------------------------------- #

function sandboxFixture(t){
  const dir=mkdtempSync(join(tmpdir(),'lab-offline-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'research-cache'));
  const date='2026-01-05';
  const rows=[{date,open:10,high:11,low:9,close:10,volume:1000,factor:1,signalClose:10,signalHigh:11,signalLow:9}];
  writeFileSync(join(dir,'research-cache',`000001-${date}-${date}-${date}.json`),JSON.stringify({symbol:'000001',name:'平安银行',rows}));
  writeFileSync(join(dir,'breadth-year.json'),JSON.stringify({records:[{date,up:1,down:0,total:1,covered:1,excluded:0}]}));
  return dir;
}

test('真实沙箱：已确认脚本在 lab_runner 中读取合成行情并返回结构化结果',{timeout:120000},async t=>{
  const REAL_DIR=sandboxFixture(t);
  const code=[
    'from lab import load_bars, market_breadth, output',
    'bars = load_bars("000001")',
    'breadth = market_breadth()',
    'output.summary("bars=%d breadth=%d" % (len(bars), len(breadth)))',
    'output.table([{"date": bars[-1]["date"], "close": bars[-1]["close"]}], title="last bar")',
  ].join('\n');
  const {call}=await client(t,{
    dataDir:REAL_DIR,snapshot:()=>({...readSnapshot(REAL_DIR),version:dataSnapshot(REAL_DIR).version}),
    run:(code,options)=>runLab(code,options),
    answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:'```python\n'+code+'\n```'}:{value:planJson},
  });
  const id=await openConversation(call);
  const [messageStatus]=await call('POST',`/conversations/${id}/messages`,{message:'平安银行日线与市场广度'});
  assert.equal(messageStatus,201);
  assert.equal((await call('POST',`/conversations/${id}/confirm`,{confirm:true}))[0],200);
  assert.equal((await call('POST',`/conversations/${id}/script`,{}))[0],201);
  const [status,body]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(status,201,JSON.stringify(body).slice(0,400));
  assert.equal(body.run.ok,true);
  // 码哈希在 Node 与 Python 两侧一致；结果里带真实快照与行数。
  assert.equal(body.run.runnerCodeHash,body.run.codeHash);
  assert.equal(body.run.summary,'bars=1 breadth=1');
  assert.ok(body.run.tables[0].rows.length>=1);
  assert.equal(typeof body.run.tables[0].rows[0].date,'string');
  assert.ok(body.run.snapshot?.symbols?.['000001']?.cache,'结果应绑定实际读取的缓存文件');
});

test('真实沙箱：被静态检查拒绝的脚本如实返回错误，而不是伪造结果',{timeout:120000},async t=>{
  const REAL_DIR=sandboxFixture(t);
  const {call}=await client(t,{
    dataDir:REAL_DIR,snapshot:()=>({...readSnapshot(REAL_DIR),version:dataSnapshot(REAL_DIR).version}),
    run:(code,options)=>runLab(code,options),
    answer:async(_o,_p,messages)=>messages[0].content.includes('受控沙箱')?{value:'import os\nos.system("echo hacked")\n'}:{value:planJson},
  });
  const id=await openConversation(call);
  await call('POST',`/conversations/${id}/messages`,{message:'越权脚本'});
  await call('POST',`/conversations/${id}/confirm`,{confirm:true});
  assert.equal((await call('POST',`/conversations/${id}/script`,{}))[0],201);
  const [status,body]=await call('POST',`/conversations/${id}/run`,{});
  assert.equal(status,422);
  assert.equal(body.run.ok,false);
  assert.match(body.run.error,/静态检查失败/);
  assert.equal(body.run.tables,undefined);
});
