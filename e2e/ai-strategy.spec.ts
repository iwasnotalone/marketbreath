import type {Page} from '@playwright/test';
import {test,expect} from './fixtures';
test.skip(process.env.AI_LIVE_TEST!=='1','Explicit opt-in: uses configured model credits and real market data');

// The wizard always renders four .ai-step buttons; steps not yet reachable are disabled, so a
// click doubles as a wait for the version/draft to load. Saving or restoring a version sets the
// step to 3 (details) once its fetch settles, which can undo a click that happened first, so the
// click is retried until the step stays active.
const goStep=async(page:Page,n:number)=>{const step=page.locator('.ai-step').nth(n-1);await expect(step).toBeEnabled({timeout:15000});await expect(async()=>{await step.click({timeout:5000});await page.waitForTimeout(120);await expect(step).toHaveClass(/is-active/);}).toPass({timeout:15000});};

test('rising MA10/20/60 and full investment recover obsolete blockers without mandatory stop parameters',async({page,context})=>{
  test.setTimeout(180000);
  const alignment=[{left:{kind:'sma',period:10},op:'gt',right:{kind:'sma',period:20},multiplier:1},{left:{kind:'sma',period:20},op:'gt',right:{kind:'sma',period:60},multiplier:1}];
  const previousSpec={name:'三均线',symbol:'000001',entry:{match:'all',conditions:alignment},exit:{match:'any',conditions:[{left:{kind:'field',name:'close'},op:'lt',right:{kind:'sma',period:10},multiplier:1}]},positionPct:30,stopLossPct:null,takeProfitPct:null,maxHoldingBars:null,timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'原始要求：三条均线分别向上，多头排列，满仓买入，收盘低于MA10全部卖出。',assumptions:[],unresolved:['均线斜率不支持','满仓100%不支持，30仅为占位','必须补充百分比止损或止盈或最长持仓期限','\\\\']};
  const response=await context.request.post('/api/ai-strategies/draft',{headers:{'X-App-Request':'stock-web'},data:{modelProvider:'deepseek',previousSpec,description:'保持原策略完整条件并解决旧版限制：000001，MA10>MA20>MA60，而且MA10、MA20、MA60各自严格大于前一有效交易日的同周期均线，所有条件满足才满仓买入。收盘价低于MA10全部卖出。全部信号收盘确认，下一可交易日开盘执行，不加仓。不设置额外百分比止损、百分比止盈或最长持仓期限。'}});
  expect(response.status(),await response.text()).toBe(200);const draft=await response.json();const spec=draft.spec;
  expect(spec.unresolved).toEqual([]);expect(spec.positionPct).toBe(100);
  expect([spec.stopLossPct,spec.takeProfitPct,spec.maxHoldingBars]).toEqual([null,null,null]);
  for(const period of [10,20,60])expect(spec.entry.conditions.some((c:any)=>c.left.kind==='sma'&&c.left.period===period&&!c.left.lag&&c.op==='gt'&&c.right.kind==='sma'&&c.right.period===period&&c.right.lag===1)).toBe(true);
  expect(spec.entry.conditions).toHaveLength(5);
  const saved=await context.request.post('/api/ai-strategies/versions',{headers:{'X-App-Request':'stock-web'},data:{spec,description:'Regression: rising MAs and full investment',modelProvider:'deepseek'}});
  expect(saved.status()).toBe(201);const version=await saved.json();
  await page.goto(`/ai-strategies?version=${version.id}`);
  // ?version= restores straight into step 3; the rule text only exists on step 2.
  await goStep(page,2);
  for(const period of [10,20,60])await expect(page.getByText(`MA${period} 大于 上一交易日的MA${period}`,{exact:true})).toBeVisible();
  await expect(page.getByText('账户权益 100% · 持仓期间不加仓',{exact:true})).toBeVisible();
  // Back to step 3 for the backtest configuration form.
  await goStep(page,3);
  await page.getByLabel('开始日期',{exact:true}).fill('2026-10-12');await page.getByLabel('结束日期',{exact:true}).fill('2026-12-10');
  const submitted=page.waitForResponse(r=>r.url().endsWith('/api/research/backtests')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'检查脚本并开始回测'}).click();const task=await (await submitted).json();expect(task.id).toBeTruthy();
  await expect.poll(async()=>{const j=await (await context.request.get(`/api/research/jobs/${task.id}`)).json();if(j.status==='failed')throw Error(j.error);return j.status;},{timeout:90000,intervals:[1000,2000]}).toBe('completed');
});

// Explicit live integration: uses the configured model and real/cached AKShare data.
test('natural language generates a version, AKQuant executes it, bundle downloads and revision persists',async({page,context})=>{
  test.setTimeout(240000);
  await page.goto('/analysis?workspace=strategy');
  await expect(page.getByRole('heading',{name:'把交易想法变成可回测策略'})).toBeVisible();
  await page.getByLabel('策略描述').fill('000001 平安银行，单股票日线只做多。收盘价向上突破20日均线时，下一交易日开盘买入账户权益30%。已经持仓不加仓。相对实际成交成本收盘亏损5%或盈利10%，或者持仓达到10个有效交易日时，下一可交易日开盘卖出。收盘止损，不要盘中止损。卖出成交当天不重新买入。');
  const drafted=page.waitForResponse(r=>r.url().endsWith('/api/ai-strategies/draft'));
  await page.getByRole('button',{name:'生成策略规则与脚本',exact:true}).click();
  const draftResponse=await drafted;expect(draftResponse.status(),await draftResponse.text()).toBe(200);
  // Generation lands on step 2 (rules), where the version is saved.
  await expect(page.getByRole('button',{name:'保存脚本版本',exact:true})).toBeEnabled({timeout:120000});
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/ai-strategies/versions')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'保存脚本版本',exact:true}).click();
  const response=await saved;expect(response.status()).toBe(201);const version=await response.json();
  expect(version.spec.symbol).toBe('000001');expect(version.spec.entry.conditions[0].op).toBe('cross_above');
  // Saving advances to step 3, so the backtest form is already mounted.
  await page.getByLabel('开始日期',{exact:true}).fill('2026-10-12');
  await page.getByLabel('结束日期',{exact:true}).fill('2026-12-10');
  const submitted=page.waitForResponse(r=>r.url().endsWith('/api/research/backtests')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'检查脚本并开始回测'}).click();
  const taskResponse=await submitted;expect(taskResponse.status(),await taskResponse.text()).toBe(202);const task=await taskResponse.json();
  await expect.poll(async()=>{const r=await context.request.get(`/api/research/jobs/${task.id}`);const j=await r.json();if(j.status==='failed')throw Error(j.error);return j.status;},{timeout:120000,intervals:[1000,2000]}).toBe('completed');
  const finished=await (await context.request.get(`/api/research/jobs/${task.id}`)).json();
  expect(finished.result.validation.ok).toBe(true);expect(finished.result.validation.smoke.passed).toBe(true);
  expect(finished.result.curve.length).toBeGreaterThan(10);
  console.log(JSON.stringify({jobId:task.id,versionId:version.id,artifactId:finished.result.artifactId,metrics:finished.result.metrics}));
  await expect(page.getByRole('link',{name:'下载完整回测包',exact:false})).toBeVisible({timeout:15000});
  const download=page.waitForEvent('download');await page.getByRole('link',{name:'下载完整回测包',exact:false}).click();await (await download).saveAs('artifacts/ai-strategy-backtest.zip');
  await page.screenshot({path:'artifacts/ai-strategy-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.screenshot({path:'artifacts/ai-strategy-mobile.png',fullPage:true});
  // Submitting the backtest lands on step 4 (results); the rule editor lives on step 2.
  await goStep(page,2);
  await page.getByText('编辑完整规则',{exact:true}).click();
  await page.getByLabel('完整策略规则').fill(JSON.stringify({...version.spec,positionPct:20},null,2));
  await page.getByRole('button',{name:'应用规则修改'}).click();
  await expect(page.getByRole('button',{name:'保存脚本版本',exact:true})).toBeEnabled();
  const revised=page.waitForResponse(r=>r.url().endsWith('/api/ai-strategies/versions')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'保存脚本版本',exact:true}).click();
  const revision=await (await revised).json();
  await expect(page).toHaveURL(new RegExp(`version=${revision.id}`));
  // Saving the revision advances to step 3; the rule summary is on step 2.
  await goStep(page,2);
  await expect(page.getByText('账户权益 20% · 持仓期间不加仓',{exact:true})).toBeVisible();
  // Reloading with ?version= also restores into step 3.
  await page.reload();await goStep(page,2);
  await expect(page.getByText('账户权益 20% · 持仓期间不加仓',{exact:true})).toBeVisible();
  const old=await (await context.request.get(`/api/research/jobs/${task.id}`)).json();expect(old.input.spec.positionPct).toBe(30);
});
