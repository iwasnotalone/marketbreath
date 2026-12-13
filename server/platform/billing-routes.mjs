import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {billing,settingsSchema} from './billing.mjs';
import {pool} from './db.mjs';
import {requireAuth,requireAdmin,protectWrite} from './auth.mjs';
import {assert} from './config.mjs';
import {modelOptions} from '../chat-models.mjs';
export const billingRouter=Router();billingRouter.use(requireAuth,protectWrite);
billingRouter.get('/',async(req,res)=>res.json(await billing.summary(req.user.id)));
export const billingAdminRouter=Router();billingAdminRouter.use(requireAuth,requireAdmin,protectWrite);
billingAdminRouter.get('/',async(req,res)=>{
  const page=Math.max(1,Math.min(10000,parseInt(req.query.page)||1));
  const owner=req.query.owner?z.string().uuid().parse(req.query.owner):null;
  const [config,users,records,totals,count]=await Promise.all([
    billing.settings(),
    pool.query('SELECT u.id,u.phone,u.nickname,a.daily_credits,a.bonus_credits,a.disabled FROM app_users u LEFT JOIN ai_accounts a ON a.owner_id=u.id ORDER BY u.created_at DESC'),
    pool.query(`SELECT b.*,u.phone,u.nickname,(SELECT json_agg(c ORDER BY c.created_at) FROM ai_charges c WHERE c.budget_id=b.id) AS calls FROM ai_budgets b JOIN app_users u ON u.id=b.owner_id WHERE ($1::uuid IS NULL OR b.owner_id=$1) ORDER BY b.created_at DESC,b.id LIMIT 20 OFFSET $2`,[owner,(page-1)*20]),
    pool.query("SELECT coalesce(sum(cost_micros),0) AS cost_micros,coalesce(sum(CASE WHEN status IN ('reserved','review') THEN greatest(reserved_micros,cost_micros) ELSE 0 END),0) AS held_micros,count(*) FILTER(WHERE status='review')::int AS pending_review FROM ai_budgets WHERE day=(now() AT TIME ZONE 'Asia/Shanghai')::date OR status IN ('reserved','review')"),
    pool.query('SELECT count(*)::int AS n FROM ai_budgets WHERE ($1::uuid IS NULL OR owner_id=$1)',[owner])
  ]);
  res.json({config,models:modelOptions().map(({id,model})=>({id,model})),users:users.rows,records:records.rows,total:count.rows[0].n,totals:totals.rows[0]});
});
billingAdminRouter.post('/settings',async(req,res)=>{
  const config=settingsSchema.parse(req.body);
  await billing.locked(async c=>{
    const before=await billing.settings(c);
    await c.query('UPDATE ai_settings SET config=$1,updated_at=now() WHERE id=1',[config]);
    await c.query('INSERT INTO ai_admin_audit(id,admin_id,action,detail) VALUES($1,$2,$3,$4)',[randomUUID(),req.user.id,'settings',{before,after:config}]);
  });res.json({ok:true});
});
billingAdminRouter.post('/users/:id',async(req,res)=>{
  const id=z.string().uuid().parse(req.params.id),body=z.object({dailyCredits:z.number().int().min(0).max(100000).nullable(),disabled:z.boolean(),addCredits:z.number().int().min(0).max(100000)}).parse(req.body);
  await billing.locked(async c=>{
    assert((await c.query('SELECT 1 FROM app_users WHERE id=$1',[id])).rowCount,'用户不存在',404);
    const before=await billing.account(c,id);
    await c.query('UPDATE ai_accounts SET daily_credits=$2,disabled=$3,bonus_credits=bonus_credits+$4 WHERE owner_id=$1',[id,body.dailyCredits,body.disabled,body.addCredits]);
    await c.query('INSERT INTO ai_admin_audit(id,admin_id,owner_id,action,detail) VALUES($1,$2,$3,$4,$5)',[randomUUID(),req.user.id,id,'quota',{before,change:body}]);
  });res.json({ok:true});
});
billingAdminRouter.post('/review/:id',async(req,res)=>{
  const id=z.string().uuid().parse(req.params.id),body=z.object({costCny:z.number().min(0).max(100000),note:z.string().trim().min(1).max(1000)}).parse(req.body);
  await billing.locked(async c=>{
    const b=(await c.query('SELECT * FROM ai_budgets WHERE id=$1',[id])).rows[0];assert(b?.status==='review','该任务不在待核对状态',409);
    const known=Number((await c.query("SELECT coalesce(sum(cost_micros),0) AS n FROM ai_charges WHERE budget_id=$1 AND status='completed'",[id])).rows[0].n);
    const total=Math.round(body.costCny*1e6);assert(total>=known,'核对总成本不能小于已确认的用量成本');
    const calls=(await c.query("SELECT id FROM ai_charges WHERE budget_id=$1 AND status IN ('unknown','started') ORDER BY created_at",[id])).rows;
    assert(calls.length,'没有待核对调用',409);
    for(let i=0;i<calls.length;i++)await c.query("UPDATE ai_charges SET status='completed',cost_micros=$2,finished_at=now() WHERE id=$1",[calls[i].id,i===0?total-known:0]);
    await c.query('INSERT INTO ai_admin_audit(id,admin_id,owner_id,action,detail) VALUES($1,$2,$3,$4,$5)',[randomUUID(),req.user.id,b.owner_id,'reconcile',{budgetId:id,...body}]);
    await billing.settleIn(c,id);
  });res.json({ok:true});
});
