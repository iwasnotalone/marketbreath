import { Catch, Controller, Get, Inject, Post, Req, Res, UseFilters, type ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError } from 'zod';
import type { AuthRequest } from './auth.types.ts';
import { authorize, publicUser, token } from './guards.ts';
import { SessionError, SessionService } from './session.service.ts';

class AuthErrors {
  catch(error:unknown,host:ArgumentsHost) {
    const res=host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return res.end();
    if (error instanceof ZodError) return res.status(400).json({error:error.issues.map(x=>x.message).join('；')});
    if (error instanceof SessionError) {
      if (error.retry!==undefined) res.set('Retry-After',String(error.retry));
      return res.status(error.status).json({error:error.message,...(error.includeRetry?{retryAfter:error.retry}:{})});
    }
    // Forward unexpected errors to the existing platform error middleware.
    return host.switchToHttp().getNext()(error);
  }
}
Catch()(AuthErrors);
const options=()=>({httpOnly:true,sameSite:'lax' as const,secure:process.env.COOKIE_SECURE==='true'||process.env.NODE_ENV==='production',path:'/'});
const attempt=(req:AuthRequest)=>({address:req.socket.remoteAddress,path:req.path,body:req.body});

export class AuthController {
  private readonly service:SessionService;
  constructor(service:SessionService) { this.service=service; }
  async me(req:AuthRequest,res:Response) {
    res.json({user:publicUser(await this.service.current(token(req)))});
  }
  capabilities(_req:AuthRequest,res:Response) { res.json(this.service.capabilities()); }
  async code(req:AuthRequest,res:Response) { res.status(200).json(await this.service.code(attempt(req))); }
  login(req:AuthRequest,res:Response) { return this.signIn(req,res,'login'); }
  register(req:AuthRequest,res:Response) { return this.signIn(req,res,'register'); }
  private async signIn(req:AuthRequest,res:Response,action:'login'|'register') {
    const {user,created}=await this.service.authenticate(attempt(req),action);
    if (this.service.sqlite) req.authUserId=user.id;
    const value=await this.service.issue(token(req),user.id);
    req.authUserId=user.id;
    res.cookie('stock_session',value,{...options(),maxAge:30*86400000});
    res.status(created?201:200).json({user:publicUser(user),created});
  }
  async logout(req:AuthRequest,res:Response) {
    await this.service.logout(token(req));
    res.clearCookie('stock_session',options());
    res.status(200).json({ok:true});
  }
  private async identify(req:AuthRequest,res:Response) {
    const user=await this.service.current(token(req));
    return authorize(req,res,user) ? user : null;
  }
  async logoutOthers(req:AuthRequest,res:Response) {
    const user=await this.identify(req,res);
    if (!user) return;
    await this.service.logoutOthers(user.id,token(req));
    res.status(200).json({ok:true});
  }
  async profile(req:AuthRequest,res:Response) {
    const user=await this.identify(req,res);
    if (user) res.status(200).json(await this.service.profile(user.id,req.body));
  }
  async usage(req:AuthRequest,res:Response) {
    const user=await this.identify(req,res);
    if (user) res.json(await this.service.usage(user.id));
  }
}
Controller('api/auth')(AuthController);
Inject(SessionService)(AuthController,undefined,0);
UseFilters(AuthErrors)(AuthController);
const proto=AuthController.prototype;
for (const [method,route] of [
  ['me',Get('me')],['capabilities',Get('capabilities')],['usage',Get('usage')],
  ['code',Post('code')],['login',Post('login')],['register',Post('register')],
  ['logout',Post('logout')],['logoutOthers',Post('logout-others')],['profile',Post('profile')]
] as const) {
  Req()(proto,method,0);
  Res()(proto,method,1);
  route(proto,method,Object.getOwnPropertyDescriptor(proto,method)!);
}
