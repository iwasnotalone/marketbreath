import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { pool } from '../../platform/db.mjs';
import { rateLimit } from '../../platform/redis.mjs';
import { postgresRepository } from './postgres.repository.ts';
import { authorize, hash, token, writeProtection } from './guards.ts';
import type { AuthRequest, SessionRepository } from './auth.types.ts';
import type { LoginUser } from './auth.service.ts';

export const sessions = {
  stack:'postgres', passwords:postgresRepository(pool),
  async lookup(digest): Promise<LoginUser | null> {
    const result = await pool.query(`SELECT u.id,u.phone,u.nickname,u.role,u.created_at FROM app_users u
      JOIN app_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now()`,[digest]);
    return result.rows[0] || null;
  },
  async limit(address,_path,account) {
    const key = 'auth:'+address;
    return await rateLimit(key,150,900) && await rateLimit(key+':'+account,30,900) ? null : 900;
  },
  async challenge(phone) { return await rateLimit('otp:'+phone,1,60) ? null : 60; },
  async findOrCreate(phone,nickname) {
    const inserted = await pool.query(`INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)
      ON CONFLICT(phone) DO NOTHING RETURNING id,phone,nickname,role,created_at`,[randomUUID(),phone,nickname]);
    const user: LoginUser = inserted.rows[0] || (await pool.query('SELECT id,phone,nickname,role,created_at FROM app_users WHERE phone=$1',[phone])).rows[0];
    return {user,created:Boolean(inserted.rowCount)};
  },
  async rotate(previous,digest,id) {
    await pool.query('DELETE FROM app_sessions WHERE token_hash=$1 OR expires_at<=now()',[previous]);
    await pool.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",[digest,id]);
  },
  async revoke(digest) { await pool.query('DELETE FROM app_sessions WHERE token_hash=$1',[digest]); },
  async revokeOthers(id,digest) { await pool.query('DELETE FROM app_sessions WHERE user_id=$1 AND token_hash<>$2',[id,digest]); },
  async rename(id,nickname): Promise<LoginUser | undefined> {
    return (await pool.query('UPDATE app_users SET nickname=$2 WHERE id=$1 RETURNING id,phone,nickname,role,created_at',[id,nickname])).rows[0];
  },
  async usage(id): Promise<unknown[]> {
    return (await pool.query('SELECT * FROM app_usage WHERE user_id=$1 ORDER BY id DESC LIMIT 30',[id])).rows;
  }
} satisfies SessionRepository;

export const protectWrite = writeProtection('postgres');
export async function sessionUser(req: AuthRequest) {
  const value = token(req);
  return /^[a-f0-9]{64}$/.test(value) ? sessions.lookup(hash(value)) : null;
}
export async function requireAuth(req: AuthRequest,res: Response,next: NextFunction) {
  if (authorize(req,res,await sessionUser(req))) next();
}
export async function auditUsage(req: AuthRequest,res: Response,next: NextFunction) {
  if (req.method!=='POST') return next();
  const started = Date.now();
  res.on('finish',()=>{
    void pool.query('INSERT INTO app_usage(user_id,action,status,duration_ms) VALUES($1,$2,$3,$4)',
      [req.authUserId || req.user?.id || null,req.path.split('/').at(-1),res.statusCode,Date.now()-started]).catch(()=>{});
  });
  next();
}
