import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { encodePassword, matchesPassword } from './password.ts';
import { verifiedCredential, type LoginUser } from './auth.service.ts';
import { hash, publicUser } from './guards.ts';
import type { SessionRepository } from './auth.types.ts';

type Attempt = {address?:string; body:unknown};
export class SessionError extends Error {
  status: number;
  retry?: number;
  constructor(status:number,message:string,retry?:number) {
    super(message);
    this.status=status;
    this.retry=retry;
  }
}
export const phoneNumber=z.string().regex(/^1[3-9]\d{9}$/,'请输入正确的 11 位中国大陆手机号码');
const nickname=z.string().trim().min(1,'请填写昵称').max(30,'昵称最多 30 字').refine(s=>!s.includes('\0'));
const existing=z.string().min(1).max(128);
const password=existing.min(8).refine(s=>!!s.trim(),'密码不能为空');
const registration=z.object({phone:phoneNumber,password,nickname:nickname.optional()}).strict();
const login=z.object({phone:phoneNumber,password:existing}).strict();
const change=z.object({currentPassword:existing,newPassword:password}).strict();

export class SessionService {
  readonly store: SessionRepository;
  constructor(store: SessionRepository) { this.store=store; }
  capabilities() { return {passwordLogin:true}; }
  current(value:string) {
    return /^[a-f0-9]{64}$/.test(value) ? this.store.lookup(hash(value)) : null;
  }
  private async limit(input:Attempt,action:string,identity?:string) {
    const phone=(input.body as {phone?:unknown}|null)?.phone;
    const account=identity ?? (typeof phone==='string'?phone.slice(0,32):'unknown');
    const retry=await this.store.limit(input.address,action,account);
    if (retry!==null) throw new SessionError(429,'操作过于频繁，请稍后再试',retry);
  }
  async register(input:Attempt) {
    await this.limit(input,'register');
    const body=registration.parse(input.body);
    // Always pay the same derivation cost, including duplicate and reserved numbers.
    const encoded=await encodePassword(body.password);
    const reserved=[process.env.ADMIN_PHONE,process.env.ADMIN_PHONES,process.env.RESERVED_ADMIN_PHONES].join(',').split(/[,\s]+/);
    if (!reserved.includes(body.phone)) await this.store.register(body.phone,body.nickname ?? '研究员'+body.phone.slice(-4),encoded);
    return {ok:true};
  }
  async login(input:Attempt,previous:string) {
    await this.limit(input,'login');
    const credential=await verifiedCredential(login.parse(input.body),this.store.passwords,matchesPassword);
    const value=randomBytes(32).toString('hex');
    const user=credential && await this.store.rotate(hash(previous),hash(value),credential.id,credential.hash);
    if (!user) throw new SessionError(401,'手机号或密码错误');
    return {user,value};
  }
  async changePassword(input:Attempt,user:LoginUser,value:string) {
    await this.limit(input,'change-password',user.id);
    const {currentPassword,newPassword}=change.parse(input.body);
    const credential=await verifiedCredential({phone:user.phone,password:currentPassword},this.store.passwords,matchesPassword);
    if (!credential || credential.id!==user.id || !await this.store.replace(user.phone,await encodePassword(newPassword),{...credential,session:hash(value)})) {
      throw new SessionError(401,'当前密码错误或登录已失效');
    }
  }
  async logout(value:string) { await this.store.revoke(hash(value)); }
  async logoutOthers(id:string,value:string) { await this.store.revokeOthers(id,hash(value)); }
  async profile(id:string,input:unknown) {
    const body=z.object({nickname}).strict().parse(input);
    return {user:publicUser(await this.store.rename(id,body.nickname))};
  }
  async usage(id:string) { return {events:await this.store.usage(id)}; }
}
