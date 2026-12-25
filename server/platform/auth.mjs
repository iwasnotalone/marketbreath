import {matchesPassword} from '../password.mjs';
import {Router} from 'express';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import {pool} from './db.mjs';
import {rateLimit} from './redis.mjs';
import {AppError} from './config.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
const token=req=>(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('stock_session='))?.slice(14)||'';
const publicUser=u=>u?{id:u.id,phone:u.phone,nickname:u.nickname,role:u.role,createdAt:u.created_at}:null;
const mockEnabled=()=>process.env.OTP_MODE==='mock'&&process.env.NODE_ENV!=='production';
export async function sessionUser(req){const value=token(req);if(!/^[a-f0-9]{64}$/.test(value))return null;return (await pool.query('SELECT u.id,u.phone,u.nickname,u.role,u.created_at FROM app_users u JOIN app_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now()',[hash(value)])).rows[0]||null;}
export async function requireAuth(req,res,next){const user=await sessionUser(req);if(!user)return res.status(401).json({error:'请先登录',code:'UNAUTHORIZED'});req.user=publicUser(user);res.set('Cache-Control','no-store');next();}
export function requireAdmin(req,res,next){if(req.user?.role!=='admin')return res.status(403).json({error:'仅管理员可访问'});next();}
export function protectWrite(req,res,next){if(['GET','HEAD','OPTIONS'].includes(req.method))return next();if(!req.is('application/json')||req.get('X-App-Request')!=='stock-web')return res.status(403).json({error:'请求验证失败'});const origin=req.get('Origin');if(origin){try{if(new URL(origin).host!==req.get('Host'))return res.status(403).json({error:'不接受跨站请求'});}catch{return res.status(403).json({error:'来源无效'});}}next();}
export async function auditUsage(req,res,next){if(req.method!=='POST')return next();const started=Date.now();res.on('finish',()=>{void pool.query('INSERT INTO app_usage(user_id,action,status,duration_ms) VALUES($1,$2,$3,$4)',[req.authUserId||req.user?.id||null,req.path.split('/').at(-1),res.statusCode,Date.now()-started]).catch(()=>{});});next();}
const cookieOptions=()=>({httpOnly:true,sameSite:'lax',secure:process.env.COOKIE_SECURE==='true'||process.env.NODE_ENV==='production',path:'/'});
const router=Router();router.use(protectWrite);router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
router.get('/me',async(req,res)=>res.json({user:publicUser(await sessionUser(req))}));
router.get('/capabilities',(_req,res)=>res.json({mockOtp:mockEnabled(),smsConfigured:false,passwordLogin:!mockEnabled()}));
const phone=z.string().regex(/^1[3-9]\d{9}$/);
const nickname=z.string().trim().min(1).max(30);
const schema=z.object({phone,code:z.string().regex(/^\d{6}$/),nickname:nickname.optional()});
async function limit(req,_res,next){if(!await rateLimit('auth:'+req.socket.remoteAddress,150,900)||!await rateLimit('auth:'+req.socket.remoteAddress+':'+String(req.body?.phone||'').slice(0,32),30,900))throw new AppError('操作过于频繁，请稍后重试',429);next();}
function mock(_req,_res,next){if(!mockEnabled())throw new AppError('短信服务尚未配置，本地验证码仅供开发联调',503);next();}
router.post('/code',limit,mock,async(req,res)=>{const body=z.object({phone,purpose:z.enum(['login','register'])}).parse(req.body);if(!await rateLimit('otp:'+body.phone,1,60))throw new AppError('请在 60 秒后重试',429);res.json({ok:true,retryAfter:60,expiresIn:300,mock:true});});
async function issueSession(req,res,user){
  await pool.query('DELETE FROM app_sessions WHERE token_hash=$1 OR expires_at<=now()',[hash(token(req))]);
  const value=randomBytes(32).toString('hex');await pool.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",[hash(value),user.id]);
  req.authUserId=user.id;res.cookie('stock_session',value,{...cookieOptions(),maxAge:30*86400000});
}
router.post('/login',limit,async(req,res,next)=>{
  if(mockEnabled())return next();
  if(!req.body?.password)return res.status(400).json({error:'请输入密码'});
  const body=z.object({phone,password:z.string().min(1).max(128)}).strict().parse(req.body);
  const user=(await pool.query('SELECT id,password_hash FROM app_users WHERE phone=$1',[body.phone])).rows[0];
  const ok=await matchesPassword(body.password,user?.password_hash);
  const current=ok&&(await pool.query(
    'SELECT id,phone,nickname,role,created_at FROM app_users WHERE id=$1 AND password_hash=$2',
    [user.id,user.password_hash])).rows[0];
  if(!current)return res.status(401).json({error:'手机号或密码错误'});
  await issueSession(req,res,current);
  res.json({user:publicUser(current)});
});
async function mockLogin(req,res){
  const body=schema.parse(req.body);if(body.code!=='111111')throw new AppError('验证码不正确');
  const inserted=await pool.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3) ON CONFLICT(phone) DO NOTHING RETURNING id,phone,nickname,role,created_at',[randomUUID(),body.phone,body.nickname||'研究员'+body.phone.slice(-4)]);
  const user=inserted.rows[0]||(await pool.query('SELECT id,phone,nickname,role,created_at FROM app_users WHERE phone=$1',[body.phone])).rows[0];
  await issueSession(req,res,user);
  res.status(inserted.rowCount?201:200).json({user:publicUser(user),created:Boolean(inserted.rowCount)});
}
router.post('/login',mock,mockLogin);
router.post('/register',limit,mock,mockLogin);
router.post('/logout',async(req,res)=>{await pool.query('DELETE FROM app_sessions WHERE token_hash=$1',[hash(token(req))]);res.clearCookie('stock_session',cookieOptions());res.json({ok:true});});
router.post('/logout-others',requireAuth,async(req,res)=>{await pool.query('DELETE FROM app_sessions WHERE user_id=$1 AND token_hash<>$2',[req.user.id,hash(token(req))]);res.json({ok:true});});
router.post('/profile',requireAuth,async(req,res)=>{const body=z.object({nickname}).parse(req.body);res.json({user:publicUser((await pool.query('UPDATE app_users SET nickname=$2 WHERE id=$1 RETURNING id,phone,nickname,role,created_at',[req.user.id,body.nickname])).rows[0])});});
router.get('/usage',requireAuth,async(req,res)=>res.json({events:(await pool.query('SELECT * FROM app_usage WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[req.user.id])).rows}));
export default router;