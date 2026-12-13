import {test,expect} from './fixtures';
test('live free conversation answers without requesting a stock code',async({page})=>{
  test.setTimeout(120000);
  await page.goto('/analysis');
  await page.getByRole('textbox',{name:'聊天消息'}).fill('你好，我们自由聊聊。请用两句话解释为什么交易胜率高不一定赚钱，不需要查询股票。');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const answer=page.locator('.chat-turn').last().locator('.chat-markdown');
  await expect(page.locator('.chat-turn').last().getByRole('button',{name:'复制回复',exact:true})).toBeVisible({timeout:90000});
  await expect(answer).not.toContainText('请告诉我六位股票代码');
  await expect(answer).toContainText(/盈亏|亏损|盈利/);
  await expect(page.locator('.chat-turn').last().locator('.chat-role')).toHaveText('DeepSeek');
  await page.getByRole('textbox',{name:'聊天消息'}).fill('沿用刚才的话题，给我一个简单的数字例子。');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(page.locator('.chat-turn')).toHaveCount(2);
  await expect(page.locator('.chat-turn').last().getByRole('button',{name:'复制回复',exact:true})).toBeVisible({timeout:90000});
  await expect(page.locator('.chat-turn').last().locator('.chat-markdown')).toContainText(/\d/);
  await page.screenshot({path:'artifacts/free-chat.png',fullPage:true});
});
