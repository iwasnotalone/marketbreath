import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { pool, transaction } from '../../platform/db.mjs';
import { rateLimit } from '../../platform/redis.mjs';
import { postgresRepository } from './postgres.repository.ts';
import { authorize, hash, token, writeProtection } from './guards.ts';
import type { AuthRequest, SessionRepository } from './auth.types.ts';
import type { LoginUser } from './auth.service.ts';
import type { Database as PoolClient } from './postgres.repository.ts';

export const sessions = {
  stack:'postgres', passwords:postgresRepository(pool),
  async lookup(digest): Promise<LoginUser | null> {
    const result = await pool.query(`SELECT u.id,u.phone,u.nickname,u.role,u.created_at FROM app_users u
      JOIN app_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now()`,[digest]);
    return result.rows[0] || null;
  },
  async limit(address,path,account) {
    const key = 'auth:'+address;
    return await rateLimit(key,150,900) && await rateLimit(key+':'+path+':'+account,30,900) ? null : 900;
  },
  async register(phone,nickname,encoded) {
    await pool.query(`INSERT INTO app_users(id,phone,nickname,password_hash,role) VALUES($1,$2,$3,$4,'user')
      ON CONFLICT(phone) DO NOTHING`,[randomUUID(),phone,nickname,encoded]);
  },
  async replace(phone,encoded,expected) {
    return transaction(async (client:PoolClient)=>{
      const {rows}=await client.query<{id:string;password_hash:string|null}>('SELECT id,password_hash FROM app_users WHERE phone=$1 FOR UPDATE',[phone]);
      if (rows.length!==1) return false;
      const {id,password_hash}=rows[0];
      if (expected) {
        if (expected.id!==id || expected.hash!==password_hash) return false;
        const valid=await client.query('SELECT 1 FROM app_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>clock_timestamp() FOR UPDATE',[expected.session,id]);
        if (!valid.rows.length) return false;
      }
      await client.query('UPDATE app_users SET password_hash=$1 WHERE id=$2',[encoded,id]);
      await client.query('DELETE FROM app_sessions WHERE user_id=$1',[id]);
      return true;
    });
  },
  async rotate(previous,digest,id,expectedHash) {
    // Take the same row lock as replace before issuing a session, not during scrypt.
    return transaction(async (client:PoolClient)=>{
      const {rows}=await client.query<LoginUser>(`SELECT id,phone,nickname,role,created_at FROM app_users
        WHERE id=$1 AND password_hash=$2 FOR UPDATE`,[id,expectedHash]);
      if (!rows.length) return null;
      await client.query('DELETE FROM app_sessions WHERE token_hash=$1 OR expires_at<=now()',[previous]);
      await client.query("INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",[digest,id]);
      return rows[0];
    });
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
