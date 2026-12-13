import {test,expect} from './fixtures';
test('real backtest completes, exposes trades and rejects invalid rules',async({page,request})=>{
  test.setTimeout(120000);
  await page.goto('/backtest');
  await page.getByLabel('开始日期').fill('2026-10-12');
  await page.getByLabel('结束日期').fill('2026-12-10');
  await page.getByRole('button',{name:'提交回测任务'}).click();
  await expect(page.getByRole('heading',{name:'成交明细'})).toBeVisible({timeout:90000});
  await expect(page.getByRole('heading',{name:'假设与验证边界'})).toBeVisible();
  await page.screenshot({path:'artifacts/backtest-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.screenshot({path:'artifacts/backtest-mobile.png',fullPage:true});
  const invalid=await page.request.post('/api/research/backtests',{headers:{'X-App-Request':'stock-web'},data:{symbol:'000001',start:'2026-10-12',end:'2026-12-10',capital:100000,fast:30,slow:20,allocationPct:90,commissionBps:3,stampTaxBps:5,slippageBps:5}});
  expect(invalid.status()).toBe(400);
});
