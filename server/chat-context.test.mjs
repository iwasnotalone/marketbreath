import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveStock,conversationHistory} from './chat-context.mjs';
import {ResearchStore} from './modules/research/sqlite-research.repository.ts';
import {mainBoardPattern,analysisPattern} from './stock-scope.mjs';
test('ChiNext is supported for analysis but not main-board backtests',()=>{
  for(const code of ['300308','301001']){assert.equal(resolveStock(`${code}咋样`).symbol,code);assert.ok(analysisPattern.test(code));assert.ok(!mainBoardPattern.test(code));}
  assert.equal(resolveStock('中际旭创咋样',null,[{code:'300308',name:'中际旭创'}]).symbol,'300308');
  assert.equal(resolveStock('止损参考呢','300308').symbol,'300308');
  assert.ok(resolveStock('688001咋样').clarification);
});
test('chat resolves explicit stocks and preserves context without mistaking money for a code',()=>{
  assert.equal(resolveStock('分析 000001').symbol,'000001');
  assert.equal(resolveStock('我有100000元，仓位多少？','000001').symbol,'000001');
  assert.equal(resolveStock('看看平安银行',null,[{code:'000001',name:'平安银行'}]).symbol,'000001');
  assert.ok(resolveStock('000001 和 600000').clarification);
  assert.ok(resolveStock('换成不存在公司','000001').clarification);
  assert.equal(resolveStock('你好').mode,'chat');
});
test('open conversation and general discussion do not force stock lookup',()=>{
  for(const question of ['分析一下阴线买入这个策略','聊聊市场广度','什么是止损','谢谢','换个话题，讨论一下风险管理']){
    assert.deepEqual(resolveStock(question,'000001'),{mode:'chat'});
  }
  assert.equal(resolveStock('它明天有哪些入场条件？','000001').symbol,'000001');
  assert.equal(resolveStock('分析瑞芯微最近的走势',null,[{code:'603893',name:'瑞芯微'}]).symbol,'603893');
});
test('history uses only completed preceding turns and last six',()=>{
  const jobs=Array.from({length:10},(_,i)=>({id:String(i),status:'completed',input:{question:String(i)},result:{narrative:'answer'}}));
  jobs[6].status='failed';
  assert.deepEqual(conversationHistory(jobs,jobs[8]).map(x=>x.question),['1','2','3','4','5','7']);
});
test('conversation persistence is isolated and not truncated by global history limit',()=>{
  const store=new ResearchStore(':memory:');
  try{store.saveConversation('one',{question:'first',symbol:'000001'});store.saveConversation('one',{question:'follow up',symbol:'600000'});
    assert.equal(store.conversation('one').title,'first');assert.equal(store.conversation('one').context.symbol,'600000');
    const ids=[];for(let i=0;i<40;i++)ids.push(store.create('analysis',{conversationId:'one',question:String(i)}));
    store.create('analysis',{conversationId:'two'});
    assert.deepEqual(store.conversationJobs('one').map(x=>x.id),ids);assert.equal(store.conversationJobs('two').length,1);
  }finally{store.close();}
});
