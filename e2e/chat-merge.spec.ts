import {test,expect,type Page} from '@playwright/test';
const user={id:'01000000-0000-4000-8000-000000000101',nickname:'测试用户',role:'user'};
const group={match:'all',conditions:[{left:{kind:'price',name:'close'},op:'gt',right:{kind:'ma',period:20},multiplier:1}]};
const spec={name:'均线回踩',symbol:'600519',assetType:'stock',exchange:'sh',entry:group,exit:{...group,conditions:[{...group.conditions[0],op:'lt'}]},positionPct:20,stopLossPct:5,takeProfitPct:15,maxHoldingBars:null,timing:'close_signal_next_open',riskTiming:'close_signal_next_open',rationale:'回踩后确认',assumptions:[],unresolved:[]};
async function setup(page:Page){
 const drafts:any[]=[],saves:any[]=[],chats:any[]=[];
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  let json:unknown={user,conversations:[],jobs:[],versions:[],strategies:[],items:[],messages:[],models:[{id:'deepseek',label:'DeepSeek',configured:true}]};
  if(path==='/api/ai-strategies/draft'){
    drafts.push(request.postDataJSON());
    json=drafts.length===1?{guidance:{reason:'缺少退出条件',questions:['准备在什么情况下卖出？','仓位多少？']}}:{spec,code:'preview'};
  }
  if(path==='/api/ai-strategies/versions'){saves.push(request.postDataJSON());json={...saves[0],id:'01000000-0000-4000-8000-000000000103',code:'preview',createdAt:'2026-12-10T10:00:00Z'}}
  if(path==='/api/research/chat'){chats.push(request.postDataJSON());json={id:'01000000-0000-4000-8000-000000000102',status:'completed',input:{question:chats[0].question},result:{type:'message',narrative:'回复测试',aiMode:'deepseek'}}}
  await route.fulfill({json});
 });return {drafts,saves,chats};
}
for(const width of [390,1440])test(`AI 对话：补问、确认和保存 ${width}`,async({page})=>{
 await page.setViewportSize({width,height:844});const {drafts,saves}=await setup(page);await page.goto('/analysis');
 const input=page.getByLabel('聊天消息',{exact:true});await expect(input).toBeInViewport();
 await expect(page.locator('.app-nav').getByText('AI 对话',{exact:true})).toBeVisible();
 await expect(page.getByText('AI 策略编写',{exact:true})).toHaveCount(0);
 await expect(page.locator('#chat-history')).toBeHidden();await expect(page.locator('.credit-note,.chat-suggestions,.composer-help')).toHaveCount(0);
 await input.fill('帮我生成策略，600519 收盘站上20日线时买入');await input.press('Enter');
 await expect(page.getByText(/准备在什么情况下卖出/).first()).toBeVisible();expect(drafts[0].chat).toBe(true);expect(saves).toHaveLength(0);
 await page.getByRole('button',{name:'新对话'}).click();
 await page.getByRole('button',{name:'历史对话'}).click();
 await page.getByRole('button',{name:/策略 · .*600519/}).click();
 await expect(page.getByText(/仓位多少/).first()).toBeVisible();
 await page.locator('.chat-strategy').getByRole('button',{name:'退出策略'}).click();
 await expect(page.locator('.chat-strategy')).toBeHidden();
 await page.getByRole('button',{name:'历史对话'}).click();
 await page.getByRole('button',{name:/策略 · .*600519/}).click();
 await expect(page.getByText(/仓位多少/).first()).toBeVisible();expect(drafts).toHaveLength(1);
 await input.fill('跌破20日线卖出，仓位20%，止损5%，止盈15%');await input.press('Enter');
 const save=page.getByRole('button',{name:/保存策略/}).first();await expect(save).toBeEnabled();expect(saves).toHaveLength(0);
 expect(drafts[1].description).toContain('仓位多少');expect(drafts[1].description).toContain('600519');expect(drafts[1].description).toContain('跌破');
 let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve});
 await page.route('**/api/ai-strategies/versions',async route=>{await barrier;await route.fallback()});
 await save.click();await expect(page.getByRole('button',{name:'退出策略'}).first()).toBeDisabled();await expect(page.getByRole('button',{name:'新对话'})).toBeDisabled();release();
 await expect.poll(()=>saves.length).toBe(1);expect(saves[0].spec.symbol).toBe('600519');
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
});
test('讨论策略不自动生成；旧版链接保留参数',async({page})=>{
 const {drafts,chats}=await setup(page);await page.goto('/analysis');const input=page.getByLabel('聊天消息',{exact:true});await input.fill('先不要生成策略，什么是回踩？');await input.press('Enter');await expect.poll(()=>chats.length).toBe(1);expect(drafts).toHaveLength(0);
 await page.goto('/ai-strategies');await expect(page).toHaveURL(/analysis\?strategy=1/);await expect(input).toBeVisible();expect(drafts).toHaveLength(0);
 await page.goto('/ai-strategies?version=demo&job=abc');await expect(page).toHaveURL(/analysis\?version=demo&job=abc&workspace=strategy/);
});
