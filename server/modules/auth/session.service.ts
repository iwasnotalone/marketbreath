import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { matchesPassword } from '../../password.mjs';
import { passwordLogin } from './auth.service.ts';
import { hash, publicUser } from './guards.ts';
import type { SessionRepository } from './auth.types.ts';

type Attempt = {address?:string; path:string; body:unknown};
export class SessionError extends Error {
  status: number;
  retry?: number;
  includeRetry: boolean;
  constructor(status:number,message:string,retry?:number,includeRetry=false) {
    super(message);
    this.status=status;
    this.retry=retry;
    this.includeRetry=includeRetry;
  }
}
const mockEnabled = () => process.env.OTP_MODE==='mock' && process.env.NODE_ENV!=='production';

export class SessionService {
  readonly store: SessionRepository;
  readonly sqlite: boolean;
  private readonly phone: z.ZodString;
  private readonly nickname: z.ZodString;
  constructor(store: SessionRepository) {
    this.store=store;
    this.sqlite=store.stack==='sqlite';
    this.phone=z.string().regex(/^1[3-9]\d{9}$/,this.sqlite?'请输入正确的 11 位中国大陆手机号码':undefined);
    this.nickname=z.string().trim().min(1,this.sqlite?'请填写昵称':undefined).max(30,this.sqlite?'昵称最多 30 字':undefined);
  }
  capabilities() {
    return {mockOtp:mockEnabled(),smsConfigured:false,passwordLogin:!mockEnabled()};
  }
  current(value:string) {
    return /^[a-f0-9]{64}$/.test(value) ? this.store.lookup(hash(value)) : null;
  }
  private async limit({address,path,body}:Attempt) {
    const account=String((body as {phone?:unknown} | null)?.phone || (this.sqlite?'unknown':'')).slice(0,32);
    const retry=await this.store.limit(address,path,account);
    if (retry!==null) throw this.sqlite ? new SessionError(429,'操作过于频繁，请稍后再试',retry) : new SessionError(429,'操作过于频繁，请稍后重试');
  }
  private requireMock() {
    if (!mockEnabled()) throw new SessionError(503,this.sqlite?'短信服务尚未配置。当前联调验证码仅在本地开发模式可用。':'短信服务尚未配置，本地验证码仅供开发联调');
  }
  async code(input:Attempt) {
    await this.limit(input);
    this.requireMock();
    const {phone,purpose}=z.object({phone:this.phone,purpose:z.enum(['login','register'])}).parse(input.body);
    const retry=await this.store.challenge(phone,purpose);
    if (retry!==null) throw new SessionError(429,`请在 ${retry} 秒后重试`,this.sqlite?retry:undefined,this.sqlite);
    return {ok:true,retryAfter:60,expiresIn:300,mock:true};
  }
  async authenticate(input:Attempt,action:'login'|'register') {
    // PG counts missing passwords; SQLite rejects them before incrementing.
    if (!this.sqlite) await this.limit(input);
    if (action==='login' && !mockEnabled()) {
      if (!(input.body as {password?:unknown} | null)?.password) throw new SessionError(400,'请输入密码');
      if (this.sqlite) await this.limit(input);
      const credentials=z.object({phone:this.phone,password:z.string().min(1).max(128)}).strict().parse(input.body);
      const user=await passwordLogin(credentials,this.store.passwords,matchesPassword);
      if (!user) throw new SessionError(401,'手机号或密码错误');
      return {user,created:undefined};
    }
    if (this.sqlite) await this.limit(input);
    this.requireMock();
    const code=z.string().regex(/^\d{6}$/,this.sqlite?'验证码需为 6 位数字':undefined);
    const body=z.object({phone:this.phone,code,nickname:this.nickname.optional()}).parse(input.body);
    if (body.code!=='111111') throw new SessionError(400,this.sqlite?'验证码不正确，本地联调请输入 111111':'验证码不正确');
    return this.store.findOrCreate(body.phone,body.nickname || '研究员'+body.phone.slice(-4));
  }
  async issue(previous:string,id:string) {
    const value=randomBytes(32).toString('hex');
    await this.store.rotate(hash(previous),hash(value),id);
    return value;
  }
  async logout(value:string) { await this.store.revoke(hash(value)); }
  async logoutOthers(id:string,value:string) { await this.store.revokeOthers(id,hash(value)); }
  async profile(id:string,input:unknown) {
    const {nickname}=z.object({nickname:this.nickname}).parse(input);
    return {user:publicUser(await this.store.rename(id,nickname))};
  }
  async usage(id:string) { return {events:await this.store.usage(id)}; }
}
