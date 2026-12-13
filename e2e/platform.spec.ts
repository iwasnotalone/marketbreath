import {test,expect} from '@playwright/test';
const baseId='01000000-0000-4000-8000-000000000001',versionId='01000000-0000-4000-8000-000000000002',taskId='01000000-0000-4000-8000-000000000003';
const base={id:baseId,title:'短线低吸',active_version:versionId,active_number:1,latest_number:2,latest_status:'indexing',latest_error:null,chunks:2};
test.beforeEach(async({page})=>{
  await page.route('**/api/auth/me',r=>r.fulfill({json:{user:{id:'01000000-0000-4000-8000-000000000004',phone:'13800000000',nickname:'测试用户',role:'user'}}}));
  await page.route('**/api/research/capabilities',r=>r.fulfill({json:{knowledge:true}}));
  await page.route('**/api/knowledge',r=>r.fulfill({json:{bases:[base]}}));
  await page.route('**/api/research/conversations',r=>r.fulfill({json:{conversations:[]}}));
  await page.route('**/api/research/conversations/*',r=>r.fulfill({json:{conversation:null,jobs:[]}}));
});
test('save rules, inspect active version and preserve typed constraints on mobile',async({page})=>{
  let submitted:Record<string,unknown>|null=null;
  const task={id:taskId,kind:'index',status:'completed',input:{},result:{chunks:2},error:null};
  await page.route('**/api/knowledge',r=>{if(r.request().method()==='POST'){submitted=r.request().postDataJSON();return r.fulfill({status:202,json:{baseId,task}});}return r.fulfill({json:{bases:[base]}});});
  await page.route(`**/api/knowledge/${baseId}`,r=>r.fulfill({json:{versions:[{id:versionId,number:2,content:'不追高',constraints:{requireExit:true},status:'ready',retrieval_method:'keyword'}]}}));
  await page.route(`**/api/research/jobs/${taskId}`,r=>r.fulfill({json:task}));
  await page.route(`**/api/research/jobs/${taskId}/events`,r=>r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'completed',payload:{job:task}})+'\n\n'}));
  await page.goto('/knowledge');await expect(page.getByRole('heading',{name:'我的知识库'})).toBeVisible();await expect(page.getByText('（仍使用旧版本）',{exact:false})).toBeVisible();
  await page.getByLabel('知识标题').fill('我的低吸规则');await page.getByLabel('知识内容',{exact:true}).fill('不追高，买入前必须明确退出条件。');await page.getByLabel('单笔仓位上限',{exact:false}).fill('15');await page.getByRole('button',{name:'保存并建立索引'}).click();
  await expect(page.getByText('索引完成，可用于分析',{exact:false})).toBeVisible();expect(submitted).toMatchObject({title:'我的低吸规则',constraints:{maxPositionPct:15,requireExit:true,noLossAveraging:false}});
  await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});
test('chat uses default rules without showing a selector and keeps the composer visible',async({page})=>{
  let submitted:Record<string,unknown>|null=null;
  const job={id:taskId,kind:'analysis',status:'completed',input:{question:'分析 300308'},result:{type:'message',aiMode:'rules',narrative:'测试回答'},error:null};
  await page.route('**/api/research/chat',r=>{submitted=r.request().postDataJSON();return r.fulfill({status:202,json:job});});
  await page.route(`**/api/research/jobs/${taskId}`,r=>r.fulfill({json:job}));
  await page.route(`**/api/research/jobs/${taskId}/events`,r=>r.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({type:'completed',payload:{job}})+'\n\n'}));
  await page.goto('/analysis');await expect(page.getByLabel('交易规则',{exact:true})).toHaveCount(0);await page.getByLabel('聊天消息').fill('分析 300308');await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(page.getByText('测试回答',{exact:true})).toBeVisible();expect(submitted).toMatchObject({question:'分析 300308'});expect(submitted).not.toHaveProperty('baseId');await expect(page.getByRole('link',{name:'查看执行记录'})).toBeVisible();
  await page.setViewportSize({width:390,height:844});await expect(page.getByLabel('聊天消息')).toBeInViewport();await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
});
test('uncertain billing requires acknowledgement before manual resubmission',async({page})=>{
  await page.route(`**/api/research/jobs/${taskId}/debug`,r=>r.fulfill({json:{task:{id:taskId,kind:'analysis',status:'needs_review',input:{},error:'模型调用结果未确认',traceId:'trace-test'},attempts:[],calls:[],retrieval:[],outbox:[]}}));
  await page.goto('/task/'+taskId);const retry=page.getByRole('button',{name:'重新提交任务'});await expect(retry).toBeDisabled();await page.getByRole('checkbox').check();await expect(retry).toBeEnabled();
});
test('local mode can create a rule without an indexing task and start another rule',async({page})=>{
  let saved=false;const badRequests:string[]=[];
  page.on('request',r=>{if(r.url().includes('/jobs/'))badRequests.push(r.url());});
  await page.route('**/api/research/capabilities',r=>r.fulfill({json:{knowledge:true,knowledgeIndexing:false,stack:'sqlite'}}));
  await page.route('**/api/knowledge',r=>{if(r.request().method()==='POST'){saved=true;return r.fulfill({status:201,json:{baseId,task:null,indexing:'unavailable',message:'规则已保存，尚未建立索引。'}});}return r.fulfill({json:{bases:saved?[{...base,active_version:null,active_number:null,latest_number:1,latest_status:'unindexed',chunks:0}]:[]}});});
  await page.route(`**/api/knowledge/${baseId}`,r=>r.fulfill({json:{versions:[{id:versionId,number:1,content:'不追高',constraints:{requireExit:true},status:'unindexed',retrieval_method:'keyword'}]}}));
  await page.goto('/knowledge');await page.getByLabel('知识标题').fill('短线低吸');await page.getByLabel('知识内容',{exact:true}).fill('不追高');await page.getByRole('button',{name:'保存知识',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('规则已保存，尚未建立索引');await expect(page.getByRole('heading',{name:'编辑并保存新版本'})).toBeVisible();expect(badRequests).toEqual([]);
  await page.getByRole('button',{name:'新建知识条目'}).click();await expect(page.getByLabel('知识标题')).toBeEmpty();await expect(page.getByLabel('知识标题')).toBeFocused();await expect(page.getByRole('heading',{name:'创建知识条目'})).toBeVisible();
});
