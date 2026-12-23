import {test,expect} from './fixtures';
test('chat suggestions focus composer; drafts survive reload and stay in their own conversation',async({page})=>{
  await page.goto('/analysis');
  await expect(page.getByRole('button',{name:'看趋势'})).toHaveCount(0);
  await page.getByLabel('聊天消息').fill('分析 000338，当前趋势怎么样？');
  const input=page.getByLabel('聊天消息');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('分析 000338，当前趋势怎么样？');
  await input.press('Shift+Enter');
  await expect(page.locator('.chat-turn')).toHaveCount(0);
  await page.reload();await expect(input).toHaveValue('分析 000338，当前趋势怎么样？');
  await page.getByRole('button',{name:'历史对话',exact:true}).click();await page.getByRole('button',{name:'新对话',exact:true}).click();await expect(input).toHaveValue('');
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'历史对话',exact:true}).click();
  await expect(page.getByRole('button',{name:'历史对话',exact:true})).toHaveAttribute('aria-expanded','true');
  await page.getByRole('button',{name:'历史对话',exact:true}).click();await expect(input).toBeInViewport();
});
test('backtest keeps cost assumptions visible and lets users expand advanced inputs',async({page})=>{
  await page.goto('/backtest');
  await expect(page.getByLabel('单边滑点（基点）')).toBeHidden();
  await expect(page.getByText('资金上限 90% · 佣金 3 基点 · 税费 5 基点 · 滑点 5 基点')).toBeVisible();
  await page.getByText('仓位与交易成本').click();
  await page.getByLabel('单边滑点（基点）').fill('10');
  await expect(page.getByText('资金上限 90% · 佣金 3 基点 · 税费 5 基点 · 滑点 10 基点')).toBeVisible();
});
