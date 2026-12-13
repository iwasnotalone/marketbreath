import {test,expect} from './fixtures';
test('KDJ strategy saves 0/100 defaults, edits thresholds and runs real historical data',async({page})=>{
  test.setTimeout(120000);
  const headers={'X-App-Request':'stock-web'};let strategyId='',jobId='';
  try{
    await page.goto('/strategies');await page.getByRole('button',{name:'新建策略',exact:true}).click();
    await page.getByLabel('策略名称').fill('KDJ 默认值验证');await page.getByLabel('股票代码').fill('000001');
    await page.getByLabel('买入方式',{exact:true}).selectOption('kdj');
    await expect(page.getByLabel('买入 J 值（≤）')).toHaveValue('0');await expect(page.getByLabel('卖出 J 值（≥）')).toHaveValue('100');
    await expect(page.getByLabel('买入价（元）')).toHaveCount(0);await expect(page.getByLabel('卖出价（元）')).toHaveCount(0);
    await page.getByLabel('止损价（元）').fill('8');
    const savedResponse=page.waitForResponse(r=>r.url().endsWith('/api/strategies')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'保存到我的策略',exact:true}).click();const saved=await (await savedResponse).json();strategyId=saved.id;expect(strategyId).toBeTruthy();
    expect(saved.jBuy).toBe(0);expect(saved.jSell).toBe(100);expect(saved.buyPrice).toBeNull();expect(saved.sellPrice).toBeNull();
    await page.reload();const card=page.getByRole('article',{name:'KDJ 默认值验证'});
    await expect(card).toContainText('J ≤ 0');await expect(card).toContainText('J ≥ 100');
    await card.getByRole('button',{name:'编辑',exact:true}).click();
    await page.getByLabel('买入 J 值（≤）').fill('-5');await page.getByLabel('卖出 J 值（≥）').fill('105');
    await page.getByRole('button',{name:'保存到我的策略',exact:true}).click();await expect(card).toContainText('J ≤ -5');
    await card.getByRole('button',{name:'去回测',exact:true}).click();
    await expect(page.getByLabel('买入 J 值（≤）')).toHaveValue('-5');await expect(page.getByLabel('卖出 J 值（≥）')).toHaveValue('105');
    await page.getByLabel('买入 J 值（≤）').fill('0');await page.getByLabel('卖出 J 值（≥）').fill('100');
    await page.getByLabel('开始日期',{exact:true}).fill('2026-10-12');await page.getByLabel('结束日期',{exact:true}).fill('2026-12-10');
    const submitted=page.waitForResponse(r=>r.url().endsWith('/api/research/backtests')&&r.request().method()==='POST');
    await page.getByRole('button',{name:'开始回测',exact:true}).click();const task=await (await submitted).json();jobId=task.id;expect(jobId).toBeTruthy();
    expect(task.input.jBuy).toBe(0);expect(task.input.jSell).toBe(100);expect(task.input.sellPrice).toBeNull();
    await expect(page.getByRole('dialog',{name:'胜率与收益明细'})).not.toBeVisible();
    await expect.poll(async()=>{const current=await (await page.request.get(`/api/research/jobs/${task.id}`)).json();return current.status;},{timeout:60000}).toBe('completed');
    await expect(page.getByRole('dialog',{name:'胜率与收益明细'})).not.toBeVisible();
    await page.getByRole('button',{name:'查看详情',exact:true}).first().click();
    await expect(page.getByRole('heading',{name:/胜率结果/})).toBeVisible({timeout:60000});
    const result=await (await page.request.get(`/api/research/jobs/${jobId}`)).json();expect(result.result.engineVersion).toBe('price-winrate-1.3.0');
    expect(result.result.marketData.rows.every((r:{j:unknown})=>typeof r.j==='number')).toBeTruthy();expect(result.result.trades.length).toBeGreaterThan(0);
    for(const t of result.result.trades){expect(t.buyJ).toBeLessThanOrEqual(0);expect(t.buySignalDate<t.buyDate).toBeTruthy();if(t.exitTrigger==='j'){expect(t.exitJ).toBeGreaterThanOrEqual(100);expect(t.exitSignalDate<t.exitDate).toBeTruthy();}}
    await expect(page.getByRole('img',{name:'回测日K线与买卖点'})).toBeVisible();
    await page.getByText('KDJ 买卖信号依据',{exact:true}).click();await expect(page.getByRole('columnheader',{name:'买入信号日',exact:true})).toBeVisible();
    await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'artifacts/kdj-backtest-desktop.png'});
    await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    await page.getByRole('button',{name:'关闭回测明细'}).click();
    await expect(page.locator('.backtest-record')).toContainText('J ≤ 0 / J ≥ 100');
    expect((await (await page.request.get(`/api/strategies/${strategyId}`)).json()).jBuy).toBe(-5);
  }finally{
    if(jobId)await page.request.post(`/api/research/jobs/${jobId}/delete`,{headers,data:{}});
    if(strategyId)await page.request.post(`/api/strategies/${strategyId}/delete`,{headers,data:{}});
  }
});
