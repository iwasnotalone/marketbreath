import {test,expect} from './fixtures';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
test('admin sees database records; ordinary account cannot open backend; sidebar and themes match mobile',async({page,account})=>{
 await page.goto('/admin');await expect(page.getByRole('heading',{name:'仅管理员可访问'})).toBeVisible();
 expect((await page.request.get('/api/admin/users')).status()).toBe(403);
 await promisify(execFile)(process.execPath,['scripts/set-admin.mjs',account.phone]);
 await page.reload();await expect(page.getByRole('heading',{name:'管理后台',exact:true})).toBeVisible();
 await page.getByLabel('搜索用户').fill(account.phone);await page.getByRole('button',{name:'搜索',exact:true}).click();await expect(page.locator('tbody tr')).toHaveCount(1);await expect(page.locator('tbody')).toContainText(account.phone);
 await page.screenshot({path:'artifacts/admin-light-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'使用记录',exact:true}).click();await expect(page.locator('tbody tr').first()).toBeVisible();
 await page.getByRole('button',{name:'切换深色主题'}).filter({visible:true}).click();await page.screenshot({path:'artifacts/admin-dark-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'artifacts/admin-dark-mobile.png',fullPage:true});
 await page.getByRole('link',{name:'AI 对话',exact:true}).click();await expect(page.getByLabel('聊天消息')).toBeVisible();await expect(page.locator('.welcome-prompts')).toBeHidden();await expect(page.locator('.app-nav a').first()).toHaveText('AI 对话');
 await page.screenshot({path:'artifacts/chat-compact-dark-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:950});await page.getByRole('button',{name:'切换浅色主题'}).filter({visible:true}).click();await expect(page.locator('.app-sidebar')).toHaveCSS('position','fixed');await page.screenshot({path:'artifacts/chat-compact-light-desktop.png',fullPage:true});
});
