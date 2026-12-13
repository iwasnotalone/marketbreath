import {test,expect} from './fixtures';
import {readFileSync} from 'node:fs';
import dotenv from 'dotenv';
import pg from 'pg';
const env=dotenv.parse(readFileSync('.env.native.local'));
const headers={'X-App-Request':'stock-web'};
test('feedback persists, displays safely to admins, and rejects unauthorized requests',async({page,account,browser})=>{
  const db=new pg.Pool({connectionString:env.DATABASE_URL});const anonymous=await browser.newContext();
  const content='回测建议：增加信号说明\n<script>alert("feedback")</script>';
  try{
    expect((await anonymous.request.post('http://127.0.0.1:3001/api/feedback',{headers,data:{content:'test'}})).status()).toBe(401);
    expect((await page.request.get('/api/admin/feedback')).status()).toBe(403);
    expect((await page.request.post('/api/feedback',{headers,data:{content:'   '}})).status()).toBe(400);
    expect((await page.request.post('/api/feedback',{headers,data:{content:'x'.repeat(2001)}})).status()).toBe(400);
    expect((await page.request.post('/api/feedback',{data:{content:'missing request header'}})).status()).toBe(403);
    await page.goto('/');await page.getByRole('link',{name:'用户反馈',exact:true}).click();
    await expect(page.getByRole('button',{name:'提交反馈',exact:true})).toBeDisabled();
    await page.getByLabel('反馈内容').fill(content);
    await page.getByRole('button',{name:'提交反馈',exact:true}).click();
    await expect(page.getByRole('status')).toContainText('反馈已提交');
    await expect(page.getByLabel('反馈内容')).toHaveValue('');
    const saved=(await db.query('SELECT content FROM user_feedback WHERE owner_id=$1',[account.id])).rows;
    expect(saved).toHaveLength(1);expect(saved[0].content).toBe(content);
    // Promote only this isolated fixture account; existing users are never altered.
    await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[account.id]);
    await page.goto('/admin');await page.getByRole('button',{name:'用户反馈',exact:true}).click();
    const item=page.locator('.feedback-item').filter({hasText:content});await expect(item).toBeVisible();
    await expect(item).toContainText(account.phone);await expect(item.locator('script')).toHaveCount(0);
    await page.reload();await page.getByRole('button',{name:'用户反馈',exact:true}).click();await expect(item).toBeVisible();
    await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:'artifacts/admin-feedback.png'});
    await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    await page.goto('/feedback');await expect(page.getByLabel('反馈内容')).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'artifacts/feedback-mobile.png',fullPage:true});
  }finally{await anonymous.close();await db.query('DELETE FROM user_feedback WHERE owner_id=$1',[account.id]);await db.query("UPDATE app_users SET role='user' WHERE id=$1",[account.id]);await db.end();}
});
