import {test,expect} from './fixtures';
test.skip(process.env.AI_LIVE_TEST!=='1','Opt-in live model and AKShare validation');
test('new assets save, run with real prices and show fund and index rules',async({page,context})=>{
  test.setTimeout(240000);
  const headers={'X-App-Request':'stock-web'};
  const draft=await context.request.post('/api/ai-strategies/draft',{headers,data:{modelProvider:'deepseek',description:'场内ETF沪深300ETF 510300，收盘价大于0时买入账户权益30%，持仓2个有效日线bar后全部卖出。不设止损止盈。全部信号收盘确认、下一交易日开盘成交，不加仓。'}});
  expect(draft.status(),await draft.text()).toBe(200);
  const {spec}=await draft.json();expect(spec.assetType).toBe('etf');expect(spec.exchange).toBe('sh');expect(spec.unresolved).toEqual([]);
  for(const [assetType,exchange,symbol] of [['stock','sz','300750'],['stock','sh','688981'],['index','sh','000001'],['etf','sh','510300'],['lof','sz','161725']]){
    const saved=await context.request.post('/api/ai-strategies/versions',{headers,data:{spec:{...spec,assetType,exchange,symbol,name:`Asset validation ${assetType} ${symbol}`},description:'Asset execution validation',modelProvider:'deepseek'}});
    expect(saved.status(),await saved.text()).toBe(201);const version=await saved.json();
    await page.goto(`/ai-strategies?version=${version.id}`);
    if(assetType==='etf'||assetType==='lof'){
      await expect(page.getByLabel('交收规则')).toHaveValue('t1');
      await expect(page.getByLabel('常规涨跌幅')).toHaveValue('10');
      await expect(page.getByLabel('卖出印花税（万分之）')).toBeDisabled();
    }
    if(assetType==='index')await expect(page.getByText('指数不可直接买卖。',{exact:false})).toBeVisible();
    const response=await context.request.post('/api/research/backtests',{headers,data:{strategyType:'ai',aiVersionId:version.id,start:'2026-10-12',end:'2026-12-10',capital:100000,commissionBps:3,minCommission:5,stampTaxBps:5,slippageBps:5,volumeLimitPct:1,fundSettlement:'t1',fundLimitPct:10}});
    expect(response.status(),await response.text()).toBe(202);const task=await response.json();
    let finished:any;
    await expect.poll(async()=>{finished=await (await context.request.get(`/api/research/jobs/${task.id}`)).json();if(finished.status==='failed')throw Error(finished.error);return finished.status;},{timeout:120000,intervals:[1000,2000]}).toBe('completed');
    expect(finished.result.orderCount).toBeGreaterThan(0);expect(finished.result.tradeCount).toBeGreaterThan(0);
    const profile=finished.result.manifest.executionProfile;expect(profile.assetType).toBe(assetType);expect(profile.exchange).toBe(exchange);
    expect(profile.stampTaxBps).toBe(assetType==='stock'?5:0);
    if(symbol==='688981')expect(profile.minBuy).toBe(200);
    expect((await context.request.get(`/api/ai-strategies/runs/${task.id}/bundle`)).status()).toBe(200);
    console.log(JSON.stringify({assetType,symbol,jobId:task.id,artifactId:finished.result.artifactId,orders:finished.result.orderCount,trades:finished.result.tradeCount}));
  }
});
