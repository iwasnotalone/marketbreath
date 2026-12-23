import { Button, Card, Input } from '../components/ui/controls';
import {useEffect,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link,Navigate,useSearchParams} from 'react-router-dom';
import {api} from '../research';
import {safeNext,useAuth} from '../auth';
import {ThemeToggle} from '../theme';
export default function AuthPage({register=false}:{register?:boolean}){
 const auth=useAuth();const [params]=useSearchParams();const next=safeNext(params.get('next'));const [phone,setPhone]=useState('');const [code,setCode]=useState('');const [busy,setBusy]=useState('');const [error,setError]=useState('');const [notice,setNotice]=useState('');const [remaining,setRemaining]=useState(0);
 const capability=useQuery({queryKey:['auth-capabilities'],queryFn:()=>api<{mockOtp:boolean;passwordLogin?:boolean}>('/api/auth/capabilities')});
 useEffect(()=>{if(!remaining)return;const t=setTimeout(()=>setRemaining(x=>Math.max(0,x-1)),1000);return ()=>clearTimeout(t);},[remaining]);
 const passwordMode=capability.data?.passwordLogin===true;
 const [password,setPassword]=useState('');
 if(auth.data?.user)return <Navigate to={next} replace/>;
 async function requestCode(){setError('');setNotice('');setBusy('code');try{const response=await api<{retryAfter:number;mock:boolean}>('/api/auth/code',{phone,purpose:register?'register':'login'});setRemaining(response.retryAfter);setNotice(response.mock?'本地联调验证码：111111（不发送真实短信）':'验证码已发送');}catch(e){setError((e as Error).message);}finally{setBusy('');}}
 async function submit(e:React.FormEvent){e.preventDefault();setError('');setBusy('submit');try{await api('/api/auth/'+(register&&!passwordMode?'register':'login'),passwordMode?{phone,password}:{phone,code});window.location.assign(next);}catch(e){setError((e as Error).message);}finally{setBusy('');}}
 if(!capability.data)return <main className="auth-screen">{capability.isError?"登录服务不可用，请刷新重试":"正在加载…"}</main>;
 return <main className="auth-screen"><div className="auth-theme"><ThemeToggle/></div><Card className="auth-card"><header className="signin-intro"><Link className="auth-logo" to="/" aria-label="复盘啦首页"><span className="brand-mark">复</span><span>复盘啦</span></Link><h1>{'欢迎来到复盘啦。'}</h1><p className="muted">{passwordMode?'使用手机号和密码登录。':'手机号登录，未注册时自动创建账号。'}</p></header><form className="research-form" onSubmit={submit}><label>手机号码<Input type="tel" autoComplete="tel" inputMode="numeric" value={phone} onChange={e=>{setPhone(e.target.value.replace(/\D/g,'').slice(0,11));setPassword('');setCode('');setNotice('');}} pattern="1[3-9][0-9]{9}" maxLength={11} required placeholder="请输入手机号码"/></label>{passwordMode?<label>密码<Input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required maxLength={128} placeholder="请输入密码"/></label>:<label>验证码<div className="otp-field"><Input aria-label="验证码" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,'').slice(0,6))} pattern="[0-9]{6}" maxLength={6} required placeholder="6 位验证码"/><Button type="button" onClick={()=>void requestCode()} disabled={!!busy||remaining>0||!/^1[3-9]\d{9}$/.test(phone)}>{remaining?`${remaining}s 后重试`:busy==='code'?'获取中…':'获取验证码'}</Button></div></label>}{notice&&<p className="auth-code-notice" role="status">{notice}</p>}{error&&<p className="form-error" role="alert">{error}</p>}<Button className="primary" disabled={!!busy}>{busy==='submit'?'正在处理…':passwordMode?'登录':'登录 / 注册'}</Button></form>{capability.data?.mockOtp&&<p className="auth-note muted">本地联调：直接输入 111111 即可，无需获取验证码</p>}</Card></main>;
}
