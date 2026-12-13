import {test,expect} from './fixtures';
const headers={'X-App-Request':'stock-web'};
test('editable saved-strategy parameters, calendar, MA entry and collapsed record details',async({page})=>{
  test.setTimeout(120000);
  const strategy=await (await page.request.post('/api/strategies',{headers,data:{title:'均线与日期交互验证',symbol:'000001',buyPrice:12,sellPrice:15,stopLoss:10,rationale:'测试'}})).json();
  try{
    await page.goto(`/backtest?strategyId=${strategy.id}`);
    await expect(page.getByLabel('买入价（元）')).toHaveValue('12');
    await page.getByLabel('买入价（元）').fill('11.5');
    await page.getByLabel('卖出价（元）').fill('14');
    await page.getByRole('button',{name:'近3个月',exact:true}).click();
    await page.getByRole('button',{name:'选择开始日期',exact:true}).click();
    const calendar=page.getByRole('dialog',{name:'选择回测日期范围'});
    await calendar.getByLabel('日历年份').selectOption('2026');await calendar.getByLabel('日历月份').selectOption('9');
    await calendar.getByRole('button',{name:'2026-10-12',exact:true}).click();
    await calendar.getByRole('button',{name:'2026-11-12',exact:true}).click();
    await calendar.getByRole('button',{name:'使用这个日期范围'}).click();
    await expect(page.getByLabel('开始日期',{exact:true})).toHaveValue('2026-10-12');await expect(page.getByLabel('结束日期',{exact:true})).toHaveValue('2026-11-12');
    await page.getByLabel('结束日期',{exact:true}).fill('2026-12-10');
    async function run(){const response=page.waitForResponse(r=>r.url().endsWith('/api/research/backtests')&&r.request().method()==='POST');await page.getByRole('button',{name:'开始回测',exact:true}).click();const task=await (await response).json();expect(task.id).toBeTruthy();await expect.poll(async()=>{const current=await (await page.request.get(`/api/research/jobs/${task.id}`)).json();if(current.status==='failed')throw Error(current.error);return current.status;},{timeout:60000}).toBe('completed');await expect(page.getByRole('dialog',{name:'胜率与收益明细'})).not.toBeVisible();return task;}
    const fixed=await run();expect(fixed.input.buyPrice).toBe(11.5);expect(fixed.input.sellPrice).toBe(14);
    const saved=await (await page.request.get(`/api/strategies/${strategy.id}`)).json();expect(saved.buyPrice).toBe(12);expect(saved.sellPrice).toBe(15);
    await page.getByLabel('买入方式',{exact:true}).selectOption('ma');
    await page.getByRole('button',{name:'年线 MA250',exact:true}).click();await expect(page.getByLabel('均线周期（交易日）')).toHaveValue('250');
    await page.getByRole('button',{name:'MA60',exact:true}).click();await expect(page.getByLabel('均线周期（交易日）')).toHaveValue('60');
    await page.getByRole('button',{name:'MA20',exact:true}).click();
    await expect(page.getByLabel('买入价（元）')).toHaveCount(0);
    const ma=await run();expect(ma.input.entryMode).toBe('ma');expect(ma.input.maPeriod).toBe(20);expect(ma.input.buyPrice).toBeNull();
    const result=await (await page.request.get(`/api/research/jobs/${ma.id}`)).json();expect(result.result.marketData.rows[0].entryPrice).toBeGreaterThan(0);
    await expect(page.locator('.backtest-record')).toHaveCount(2);
    await page.reload();await expect(page.locator('.backtest-record')).toHaveCount(2);
    await expect(page.getByRole('heading',{name:/胜率结果/})).not.toBeVisible();
    await page.getByLabel('回测记录状态').selectOption('failed');await expect(page.getByText('没有符合条件的记录。')).toBeVisible();
    await page.getByLabel('回测记录状态').selectOption('completed');await expect(page.locator('.backtest-record')).toHaveCount(2);
    await page.getByLabel('搜索回测记录').fill('000001');await expect(page.locator('.backtest-record')).toHaveCount(2);
    await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'artifacts/backtest-records-desktop.png',fullPage:true});
    await page.locator('.backtest-record').first().getByRole('button',{name:'查看详情',exact:true}).click();await expect(page.getByRole('heading',{name:/胜率结果/})).toBeVisible();
    await expect(page.getByRole('img',{name:'回测日K线与买卖点'})).toBeVisible();
    await expect(page.getByRole('dialog',{name:'胜率与收益明细'})).toBeVisible();await page.screenshot({path:'artifacts/backtest-detail-desktop.png'});await page.keyboard.press('Escape');await expect(page.getByRole('heading',{name:/胜率结果/})).not.toBeVisible();
    await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'artifacts/backtest-records-mobile.png',fullPage:true});
    await page.getByRole('button',{name:'选择开始日期',exact:true}).click();await expect(calendar).toBeVisible();await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'artifacts/backtest-calendar-mobile.png'});await page.keyboard.press('Escape');await expect(calendar).not.toBeVisible();
    const other=await page.context().browser()!.newContext();
    try{
      const phone='139'+String(Math.floor(Math.random()*100000000)).padStart(8,'0');
      await other.request.post('/api/auth/code',{headers,data:{phone,purpose:'register'}});
      expect((await other.request.post('/api/auth/register',{headers,data:{phone,code:'111111'}})).status()).toBe(201);
      expect((await other.request.post(`/api/research/jobs/${ma.id}/delete`,{headers,data:{}})).status()).toBe(404);
    }finally{await other.close();}
    await page.locator('.backtest-record').first().getByRole('button',{name:'查看详情',exact:true}).click();
    await expect(page.getByRole('heading',{name:/胜率结果/})).toBeVisible();
    await page.screenshot({path:'artifacts/backtest-detail-mobile.png'});
    await page.getByRole('button',{name:'关闭回测明细'}).click();
    await page.locator('.backtest-record').first().getByRole('button',{name:'删除',exact:true}).click();
    await expect(page.locator('.backtest-record')).toHaveCount(1);
    await expect(page.getByRole('heading',{name:/胜率结果/})).not.toBeVisible();
    expect((await page.request.get(`/api/research/jobs/${ma.id}`)).status()).toBe(404);
    expect((await page.request.post(`/api/research/jobs/${ma.id}/delete`,{headers,data:{}})).status()).toBe(404);
    await page.reload();await expect(page.locator('.backtest-record')).toHaveCount(1);
    await page.locator('.backtest-record').getByRole('button',{name:'删除',exact:true}).click();
    await expect(page.locator('.backtest-record')).toHaveCount(0);
    await page.reload();await expect(page.getByText('还没有回测记录，设置条件后开始第一次回测。')).toBeVisible();
    expect((await page.request.get(`/api/strategies/${strategy.id}`)).status()).toBe(200);
  }finally{await page.request.post(`/api/strategies/${strategy.id}/delete`,{headers,data:{}});}
});
