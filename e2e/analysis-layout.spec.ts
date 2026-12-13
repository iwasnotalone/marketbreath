import {test,expect} from './fixtures';
test('compact header, bounded history and input remain in viewport at desktop and mobile sizes',async({page})=>{
 await page.goto('/analysis');await expect(page.getByLabel('聊天消息')).toBeVisible();
 await expect(page.locator('.chat-heading').getByLabel('模型',{exact:true})).toBeVisible();await expect(page.locator('.new-chat-icon')).toHaveCount(0);
 for(const viewport of [{width:1920,height:1080},{width:1440,height:900},{width:390,height:844},{width:320,height:568},{width:390,height:460}]){
  await page.setViewportSize(viewport);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight)).toBeTruthy();
  await expect(page.getByLabel('聊天消息')).toBeInViewport();
  if(viewport.width>720){
   await expect(page.locator('#chat-history')).toBeVisible();
   await expect(page.getByRole('button',{name:'＋ 新对话',exact:true})).toBeVisible();
   const history=await page.locator('#chat-history').boundingBox();const main=await page.locator('.chat-main').boundingBox();
   expect(history!.x+history!.width).toBeLessThanOrEqual(main!.x);
   await page.getByLabel('聊天消息').click();await expect(page.locator('#chat-history')).toBeVisible();
   continue;
  }
  await page.getByRole('button',{name:'历史对话',exact:true}).click();
  const history=await page.locator('#chat-history').boundingBox();const input=await page.getByLabel('聊天消息').boundingBox();expect(history).not.toBeNull();expect(input).not.toBeNull();expect(history!.y+history!.height).toBeLessThan(input!.y);
  await page.getByLabel('聊天消息').click();await expect(page.locator('#chat-history')).toBeHidden();
  await page.getByRole('button',{name:'历史对话',exact:true}).click();await page.keyboard.press('Escape');await expect(page.locator('#chat-history')).toBeHidden();await expect(page.getByRole('button',{name:'历史对话',exact:true})).toBeFocused();
 }
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:'artifacts/analysis-fixed-mobile.png',fullPage:true,animations:'disabled'});
 await page.getByRole('button',{name:'切换深色主题'}).filter({visible:true}).click();await page.getByRole('button',{name:'历史对话',exact:true}).click();await page.screenshot({path:'artifacts/analysis-fixed-history-dark.png',fullPage:true,animations:'disabled'});
 await page.keyboard.press('Escape');await page.setViewportSize({width:1440,height:900});await page.screenshot({path:'artifacts/analysis-fixed-desktop.png',fullPage:true,animations:'disabled'});
});
