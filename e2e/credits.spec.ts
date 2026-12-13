import {test,expect} from './fixtures';
import {readFileSync} from 'node:fs';
import dotenv from 'dotenv';
import pg from 'pg';
const env=dotenv.parse(readFileSync('.env.native.local'));
const headers={'X-App-Request':'stock-web'};
test('admin configures user quota and user sees balance; disabled account cannot spend',async({page,account})=>{
  const db=new pg.Pool({connectionString:env.DATABASE_URL});
  try{
    expect((await page.request.get('/api/admin/billing')).status()).toBe(403);
    await page.goto('/account');await expect(page.getByRole('heading',{name:'AI 使用额度'})).toBeVisible();
    await expect(page.locator('.credit-note')).toContainText('100');
    await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[account.id]);
    await page.goto('/admin');await page.getByRole('button',{name:'用量与额度',exact:true}).click();
    await page.getByText('用户额度管理',{exact:true}).click();await page.getByLabel('选择用户',{exact:true}).selectOption(account.id);
    await page.getByLabel('个人每日次数（留空跟随全站）').fill('25');await page.getByLabel('本次增加额外次数').fill('15');
    await page.getByLabel('暂停此用户 AI 调用').check();await page.getByRole('button',{name:'保存用户额度',exact:true}).click();await expect(page.getByRole('status')).toContainText('已保存');
    await page.getByText('全站使用限制',{exact:true}).click();
    await expect(page.getByLabel('每人每日 AI 次数',{exact:true})).toHaveValue('100');await expect(page.getByLabel('全站每日 AI 次数')).toHaveValue('500');
    await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'artifacts/admin-credits.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    await db.query("UPDATE app_users SET role='user' WHERE id=$1",[account.id]);
    await page.goto('/account');await expect(page.locator('.credit-note')).toContainText('已暂停');
    const me=await (await page.request.get('/api/credits')).json();expect(me.remaining).toBe(40);expect(me.bonus).toBe(15);
    const denied=await page.request.post('/api/research/chat',{headers,data:{question:'billing test',conversationId:crypto.randomUUID(),modelProvider:'chatgpt'}});expect(denied.status()).toBe(403);
    expect((await page.request.post(`/api/admin/billing/users/${account.id}`,{headers,data:{dailyCredits:1000,addCredits:1000,disabled:false}})).status()).toBe(403);
    await expect(page.getByText('暂无使用记录').first()).toBeVisible();await page.screenshot({path:'artifacts/account-credits-mobile.png',fullPage:true});
  }finally{await db.query('DELETE FROM ai_accounts WHERE owner_id=$1',[account.id]);await db.query("UPDATE app_users SET role='user' WHERE id=$1",[account.id]);await db.end();}
});
