import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { NextFunction, Response } from 'express';
import { sqliteRepository } from './sqlite.repository.ts';
import { authorize, hash, token, writeProtection } from './guards.ts';
import type { AuthRequest, SessionRepository } from './auth.types.ts';
import type { LoginUser } from './auth.service.ts';

const directory = process.env.DATA_DIR || join(import.meta.dirname,'../../../data');
mkdirSync(directory,{recursive:true});
export const authDb = new DatabaseSync(join(directory,'auth.sqlite'));
const db = authDb;
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,nickname TEXT NOT NULL,password TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS usage_events(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT,action TEXT NOT NULL,status INTEGER NOT NULL,duration_ms INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS usage_user ON usage_events(user_id,created_at);
CREATE TABLE IF NOT EXISTS otp_challenges(phone TEXT NOT NULL,purpose TEXT NOT NULL,salt TEXT NOT NULL,digest TEXT NOT NULL,expires_at INTEGER NOT NULL,sent_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(phone,purpose));`);
for (const [column,definition] of [['role',"TEXT NOT NULL DEFAULT 'user'"],['phone','TEXT']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name===column)) db.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_phone ON users(phone)');

const attempts = new Map<string,{count:number; until:number}>();
export const sessions = {
  stack:'sqlite', passwords:sqliteRepository(db),
  lookup(digest) {
    const row = db.prepare('SELECT users.* FROM users JOIN sessions ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?').get(digest,Date.now());
    return (row as LoginUser | undefined) ?? null;
  },
  limit(address,path,account) {
    const now = Date.now(), ip = address || 'unknown';
    for (const [key,value] of attempts) if (value.until < now) attempts.delete(key);
    for (const [key,limit] of [[ip,150],[ip+':'+path+':'+(account || 'unknown'),30]] as const) {
      const item = attempts.get(key) || {count:0,until:now+15*60*1000};
      item.count++;
      attempts.set(key,item);
      if (item.count > limit) return Math.ceil((item.until-now)/1000);
    }
    return null;
  },
  challenge(phone,purpose) {
    const now = Date.now();
    const previous = db.prepare('SELECT sent_at FROM otp_challenges WHERE phone=? ORDER BY sent_at DESC LIMIT 1').get(phone);
    if (previous && now-Number(previous.sent_at)<60000) return Math.ceil((60000-now+Number(previous.sent_at))/1000);
    const salt = randomBytes(16).toString('hex');
    db.prepare(`INSERT INTO otp_challenges VALUES(?,?,?,?,?,?,0,0) ON CONFLICT(phone,purpose) DO UPDATE SET
      salt=excluded.salt,digest=excluded.digest,expires_at=excluded.expires_at,sent_at=excluded.sent_at,attempts=0,used=0`)
      .run(phone,purpose,salt,hash(salt+'111111'),now+300000,now);
    return null;
  },
  findOrCreate(phone,nickname) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const lookup = db.prepare('SELECT * FROM users WHERE phone=?');
      const existing = lookup.get(phone);
      if (!existing) db.prepare('INSERT INTO users(id,username,nickname,password,created_at,phone) VALUES(?,?,?,?,?,?)')
        .run(randomUUID(),phone,nickname,'!otp-only',new Date().toISOString(),phone);
      const user = (existing || lookup.get(phone)) as LoginUser;
      db.exec('COMMIT');
      return {user,created:!existing};
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  },
  rotate(previous,digest,id) {
    db.prepare('DELETE FROM sessions WHERE token_hash=? OR expires_at<=?').run(previous,Date.now());
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest,id,Date.now()+30*86400000);
  },
  revoke(digest) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest); },
  revokeOthers(id,digest) { db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(id,digest); },
  rename(id,nickname) {
    db.prepare('UPDATE users SET nickname=? WHERE id=?').run(nickname,id);
    return db.prepare('SELECT * FROM users WHERE id=?').get(id) as LoginUser | undefined;
  },
  usage(id) {
    return db.prepare('SELECT id,action,status,duration_ms,created_at FROM usage_events WHERE user_id=? ORDER BY id DESC LIMIT 30').all(id);
  }
} satisfies SessionRepository;

export const protectWrite = writeProtection('sqlite');
export function sessionUser(req: AuthRequest) {
  const value = token(req);
  return /^[a-f0-9]{64}$/.test(value) ? sessions.lookup(hash(value)) : null;
}
export function requireAuth(req: AuthRequest,res: Response,next: NextFunction) {
  if (authorize(req,res,sessionUser(req))) next();
}
const actions: Record<string,string> = {
  '/api/auth/code':'request_code','/api/auth/register':'register','/api/auth/login':'login',
  '/api/auth/logout':'logout','/api/auth/profile':'profile','/api/auth/logout-others':'logout_others',
  '/api/research/chat':'chat','/api/research/analysis':'analysis','/api/research/backtests':'backtest'
};
export function auditUsage(req: AuthRequest,res: Response,next: NextFunction) {
  const action = actions[req.path];
  if (req.method!=='POST' || !action) return next();
  const started = Date.now(), userId = sessionUser(req)?.id;
  res.on('finish',()=>{
    try {
      db.prepare('INSERT INTO usage_events(user_id,action,status,duration_ms,created_at) VALUES(?,?,?,?,?)')
        .run(req.authUserId || req.user?.id || userId || null,action,res.statusCode,Date.now()-started,new Date().toISOString());
    } catch (error) { console.error('Usage log write failed',(error as NodeJS.ErrnoException).code); }
  });
  next();
}
