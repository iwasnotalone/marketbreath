import {Router} from 'express';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {matchesPassword} from './password.mjs';

const directory=process.env.DATA_DIR||path.join(path.dirname(fileURLToPath(import.meta.url)),'../data');
mkdirSync(directory,{recursive:true});
export const authDb=new DatabaseSync(path.join(directory,'auth.sqlite'));
const db=authDb;
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,nickname TEXT NOT NULL,password TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS usage_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT,action TEXT NOT NULL,status INTEGER NOT NULL,duration_ms INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS usage_user ON usage_events(user_id,created_at);
CREATE TABLE IF NOT EXISTS otp_challenges(phone TEXT NOT NULL,purpose TEXT NOT NULL,salt TEXT NOT NULL,digest TEXT NOT NULL,expires_at INTEGER NOT NULL,sent_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(phone,purpose));`);
for(const [column,definition] of [['role',"TEXT NOT NULL DEFAULT 'user'"],['phone','TEXT']])if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name===column))db.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_phone ON users(phone)');
const hash=value=>createHash('sha256').update(value).digest('hex');
const publicUser=u=>u?{id:u.id,phone:u.phone,nickname:u.nickname,role:u.role,createdAt:u.created_at}:null;
const mockEnabled=()=>process.env.OTP_MODE==='mock'&&process.env.NODE_ENV!=='production';
function token(req){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('stock_session='))?.slice(14)||'';}
export function sessionUser(req){const value=token(req);if(!/^[a-f0-9]{64}$/.test(value))return null;return db.prepare('SELECT users.* FROM users JOIN sessions ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?').get(hash(value),Date.now())||null;}
export function requireAuth(req,res,next){const user=sessionUser(req);if(!user)return res.status(401).json({error:'请先登录',code:'UNAUTHORIZED'});req.user=publicUser(user);res.set('Cache-Control','no-store');next();}
export function requireAdmin(req,res,next){if(req.user?.role!=='admin')return res.status(403).json({error:'仅管理员可访问'});next();}
export function protectWrite(req,res,next){if(['GET','HEAD','OPTIONS'].includes(req.method))return next();if(!req.is('application/json')||req.get('X-App-Request')!=='stock-web')return res.status(403).json({error:'请求验证失败，请刷新页面重试'});const origin=req.get('Origin');if(origin){try{if(new URL(origin).host!==req.get('Host'))return res.status(403).json({error:'不接受跨站请求'});}catch{return res.status(403).json({error:'来源无效'});}}next();}
export function auditUsage(req,res,next){const actions={'/api/auth/code':'request_code','/api/auth/register':'register','/api/auth/login':'login','/api/auth/logout':'logout','/api/auth/profile':'profile','/api/auth/logout-others':'logout_others','/api/research/chat':'chat','/api/research/analysis':'analysis','/api/research/backtests':'backtest'};const action=actions[req.path];if(req.method!=='POST'||!action)return next();const started=Date.now(),userId=sessionUser(req)?.id;res.on('finish',()=>{try{db.prepare('INSERT INTO usage_events(user_id,action,status,duration_ms,created_at) VALUES(?,?,?,?,?)').run(req.authUserId||req.user?.id||userId||null,action,res.statusCode,Date.now()-started,new Date().toISOString());}catch(e){console.error('Usage log write failed',e.code);}});next();}
function cookieOptions(){return {httpOnly:true,sameSite:'lax',secure:process.env.COOKIE_SECURE==='true'||process.env.NODE_ENV==='production',path:'/'};}
function issueSession(req,res,id){req.authUserId=id;db.prepare('DELETE FROM sessions WHERE token_hash=? OR expires_at<=?').run(hash(token(req)),Date.now());const value=randomBytes(32).toString('hex');db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(value),id,Date.now()+30*86400000);res.cookie('stock_session',value,{...cookieOptions(),maxAge:30*86400000});}
const attempts=new Map();
function rateLimit(req,res,next){const now=Date.now();for(const [key,value] of attempts)if(value.until<now)attempts.delete(key);const ip=req.socket.remoteAddress||'unknown';const account=String(req.body?.phone||req.user?.id||'unknown').slice(0,32);for(const [key,limit] of [[ip,150],[ip+':'+req.path+':'+account,30]]){const item=attempts.get(key)||{count:0,until:now+15*60*1000};item.count++;attempts.set(key,item);if(item.count>limit){res.set('Retry-After',String(Math.ceil((item.until-now)/1000)));return res.status(429).json({error:'操作过于频繁，请稍后再试'});}}next();}
const phone=z.string().regex(/^1[3-9]\d{9}$/,'请输入正确的 11 位中国大陆手机号码');
const nickname=z.string().trim().min(1,'请填写昵称').max(30,'昵称最多 30 字');
const purpose=z.enum(['login','register']);
const code=z.string().regex(/^\d{6}$/,'验证码需为 6 位数字');
function parse(schema,req,res){const result=schema.safeParse(req.body);if(!result.success){res.status(400).json({error:result.error.issues.map(x=>x.message).join('；')});return null;}return result.data;}
function requireMock(_req,res,next){if(!mockEnabled())return res.status(503).json({error:'短信服务尚未配置。当前联调验证码仅在本地开发模式可用。'});next();}
const router=Router();router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});router.use(protectWrite);
router.get('/me',(req,res)=>res.json({user:publicUser(sessionUser(req))}));
router.get('/capabilities',(_req,res)=>res.json({mockOtp:mockEnabled(),smsConfigured:false,passwordLogin:!mockEnabled()}));
router.post('/login',async(req,res,next)=>{
  if(mockEnabled())return next();
  if(!req.body?.password)return res.status(400).json({error:'请输入密码'});
  rateLimit(req,res,next);
},async(req,res,next)=>{
  if(mockEnabled())return next();
  const body=parse(z.object({phone,password:z.string().min(1).max(128)}).strict(),req,res);
  if(!body)return;
  const user=db.prepare('SELECT id,password FROM users WHERE phone=?').get(body.phone);
  const ok=await matchesPassword(body.password,user?.password);
  const current=ok&&db.prepare('SELECT * FROM users WHERE id=? AND password=?').get(user.id,user.password);
  if(!current)return res.status(401).json({error:'手机号或密码错误'});
  issueSession(req,res,current.id);
  res.json({user:publicUser(current)});
});
router.post('/code',rateLimit,requireMock,(req,res)=>{const body=parse(z.object({phone,purpose}),req,res);if(!body)return;const now=Date.now();const previous=db.prepare('SELECT sent_at FROM otp_challenges WHERE phone=? ORDER BY sent_at DESC LIMIT 1').get(body.phone);if(previous&&now-previous.sent_at<60000){const retryAfter=Math.ceil((60000-now+previous.sent_at)/1000);res.set('Retry-After',String(retryAfter));return res.status(429).json({error:`请在 ${retryAfter} 秒后重试`,retryAfter});}const salt=randomBytes(16).toString('hex');db.prepare('INSERT INTO otp_challenges VALUES(?,?,?,?,?,?,0,0) ON CONFLICT(phone,purpose) DO UPDATE SET salt=excluded.salt,digest=excluded.digest,expires_at=excluded.expires_at,sent_at=excluded.sent_at,attempts=0,used=0').run(body.phone,body.purpose,salt,hash(salt+'111111'),now+300000,now);res.json({ok:true,retryAfter:60,expiresIn:300,mock:true});});
for(const action of ['register','login'])router.post('/'+action,rateLimit,requireMock,(req,res)=>{const body=parse(z.object({phone,code,nickname:nickname.optional()}),req,res);if(!body)return;if(body.code!=='111111')return res.status(400).json({error:'\u9a8c\u8bc1\u7801\u4e0d\u6b63\u786e\uff0c\u672c\u5730\u8054\u8c03\u8bf7\u8f93\u5165 111111'});let user,created=false;db.exec('BEGIN IMMEDIATE');try{user=db.prepare('SELECT * FROM users WHERE phone=?').get(body.phone);if(!user){created=true;const id=randomUUID();db.prepare('INSERT INTO users(id,username,nickname,password,created_at,phone) VALUES(?,?,?,?,?,?)').run(id,body.phone,body.nickname||'\u7814\u7a76\u5458'+body.phone.slice(-4),'!otp-only',new Date().toISOString(),body.phone);user=db.prepare('SELECT * FROM users WHERE id=?').get(id);}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}issueSession(req,res,user.id);res.status(created?201:200).json({user:publicUser(user),created});});
router.post('/logout',(req,res)=>{db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token(req)));res.clearCookie('stock_session',cookieOptions());res.json({ok:true});});
router.post('/logout-others',requireAuth,(req,res)=>{db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(req.user.id,hash(token(req)));res.json({ok:true});});
router.post('/profile',requireAuth,(req,res)=>{const body=parse(z.object({nickname}),req,res);if(!body)return;db.prepare('UPDATE users SET nickname=? WHERE id=?').run(body.nickname,req.user.id);res.json({user:publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id))});});
router.get('/usage',requireAuth,(req,res)=>res.json({events:db.prepare('SELECT id,action,status,duration_ms,created_at FROM usage_events WHERE user_id=? ORDER BY id DESC LIMIT 30').all(req.user.id)}));
export default router;
