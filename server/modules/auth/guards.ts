import { createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { LoginUser } from './auth.service.ts';
import type { AuthRequest } from './auth.types.ts';

export function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}
export function token(req: Request) {
  return (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith('stock_session='))?.slice(14) || '';
}
export function publicUser(user?: LoginUser | null) {
  return user ? {id:user.id,phone:user.phone,nickname:user.nickname,role:user.role,createdAt:user.created_at} : null;
}
export function authorize(req: AuthRequest, res: Response, user: LoginUser | null) {
  const profile = publicUser(user);
  if (!profile) {
    res.status(401).json({error:'请先登录',code:'UNAUTHORIZED'});
    return false;
  }
  req.user = profile;
  res.set('Cache-Control','no-store');
  return true;
}
export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return res.status(403).json({error:'仅管理员可访问'});
  next();
}
export function writeProtection(stack: 'sqlite' | 'postgres') {
  return (req: Request, res: Response, next: NextFunction) => {
    if (['GET','HEAD','OPTIONS'].includes(req.method)) return next();
    if (!req.is('application/json') || req.get('X-App-Request') !== 'stock-web') {
      return res.status(403).json({error:stack === 'sqlite' ? '请求验证失败，请刷新页面重试' : '请求验证失败'});
    }
    const origin = req.get('Origin');
    if (origin) {
      try {
        if (new URL(origin).host !== req.get('Host')) return res.status(403).json({error:'不接受跨站请求'});
      } catch { return res.status(403).json({error:'来源无效'}); }
    }
    next();
  };
}
