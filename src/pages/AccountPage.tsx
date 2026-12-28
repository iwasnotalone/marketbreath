import { Button, Card, Input, Table } from '../components/ui/controls';
import CreditBalance,{usePlatformBilling} from '../components/CreditBalance';
import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {Header} from '../components/Header';
import {useAuth,type User} from '../auth';
import {api} from '../research';
export const actionNames:Record<string,string>={register:'注册账号',login:'登录',logout:'退出登录',profile:'更新资料',logout_others:'退出其他设备',change_password:'修改密码',chat:'股票对话',analysis:'股票分析',backtest:'策略回测',feedback:'提交用户反馈'};
export const formatTime=(s:string)=>new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
export type UsageEvent={id:number;action:string;status:number;duration_ms:number;created_at:string;phone?:string};
export default function AccountPage(){
  const user=useAuth().data?.user;
  return user ? <AccountDetails key={user.id} user={user}/> : null;
}
function AccountDetails({user}:{user:User}){const billing=usePlatformBilling();const client=useQueryClient();const [nickname,setNickname]=useState(user.nickname);const [busy,setBusy]=useState('');const [notice,setNotice]=useState('');const [error,setError]=useState('');
 const stats=useQuery({queryKey:['account-stats'],queryFn:()=>api<{conversations:number;analysis:number;backtests:number}>('/api/research/stats')});const usage=useQuery({queryKey:['my-usage'],queryFn:()=>api<{events:UsageEvent[]}>('/api/auth/usage')});
 const [currentPassword, setCurrentPassword] = useState('');
 const [newPassword, setNewPassword] = useState('');
 const [confirmation, setConfirmation] = useState('');
 const [passwordError, setPasswordError] = useState('');

 function endSession() {
   try {
     for (const key of Object.keys(sessionStorage)) {
       if (key.startsWith('chat-draft-')) sessionStorage.removeItem(key);
     }
   } finally {
     // Clear on document exit so mounted account queries cannot race the redirect.
     window.addEventListener('pagehide', () => client.clear(), {once:true});
     window.location.replace('/login');
   }
 }

 async function changePassword(event: React.FormEvent) {
   event.preventDefault();
   if (busy) return;
   if (newPassword !== confirmation) {
     setPasswordError('两次输入的新密码不一致。');
     return;
   }
   setPasswordError('');
   setBusy('change-password');
   try {
     await api('/api/auth/change-password', { currentPassword, newPassword });
     endSession();
   } catch (e) {
     setPasswordError((e as Error).message);
     setBusy('');
   }
 }

 async function action(kind:string){setBusy(kind);setError('');setNotice('');try{await api('/api/auth/'+kind,kind==='profile'?{nickname}:{});if(kind==='logout'){endSession();return;}void client.invalidateQueries({queryKey:['auth']});void usage.refetch();setNotice(kind==='profile'?'个人资料已保存。':'其他设备已退出登录。');}catch(e){setError((e as Error).message);}finally{setBusy('');}}
 return <div className="shell"><Header/><main className="account-layout"><Card className="account-hero"><div className="account-avatar" aria-hidden="true">{user.nickname.slice(0,1)}</div><div><div className="eyebrow">MY SPACE</div><h1>{user.nickname}</h1><p className="muted">{user.phone?.replace(/(\d{3})\d{4}(\d{4})/,'$1****$2')} · 加入于 {new Date(user.createdAt).toLocaleDateString('zh-CN')}</p></div><Button className="refresh" onClick={()=>void action('logout')} disabled={!!busy}>退出登录</Button></Card><Card className="cards account-stats">{[['对话记录',stats.data?.conversations,'/analysis'],['AI 对话分析',stats.data?.analysis,'/analysis'],['回测任务',stats.data?.backtests,'/backtest']].map(([label,value,url])=><Link className="card" key={label} to={String(url)}><div className="card-title">{label}<span>↗</span></div><div className="metric">{value??'—'}</div></Link>)}</Card>{stats.error&&<p role="alert" className="form-error">统计加载失败<Button className="text-button" onClick={()=>void stats.refetch()}>重试</Button></p>}{notice&&<p className="account-success" role="status">{notice}</p>}{error&&<p className="form-error" role="alert">{error}</p>}<Card className="panel"><h2>AI 使用额度</h2><CreditBalance details/></Card><div className="account-forms"><Card className="panel"><h2>个人资料</h2><form className="research-form" onSubmit={e=>{e.preventDefault();void action('profile');}}><label>手机号<Input value={user.phone||''} readOnly/></label><label>昵称<Input value={nickname} onChange={e=>setNickname(e.target.value)} required maxLength={30} autoComplete="nickname"/></label><Button className="primary" disabled={!!busy}>保存资料</Button></form></Card>
 <Card className="panel">
   <h2>账号与登录</h2>
   <form className="research-form password-change" onSubmit={changePassword}>
     <label>原密码<Input type="password" autoComplete="current-password" required
       value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} /></label>
     <label>新密码<Input type="password" autoComplete="new-password" required minLength={8} maxLength={128}
       placeholder="8 至 128 个字符" value={newPassword} onChange={e => setNewPassword(e.target.value)} /></label>
     <label>确认密码<Input type="password" autoComplete="new-password" required minLength={8} maxLength={128}
       value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>
     <p className="muted">修改后所有设备均需重新登录。忘记原密码请联系管理员。</p>
     {passwordError && <p className="form-error" role="alert">{passwordError}</p>}
     <Button type="submit" className="primary" disabled={!!busy}>修改密码</Button>
   </form>
   <p className="muted">会话最长保留 30 天。</p><Button className="refresh" onClick={()=>void action('logout-others')} disabled={!!busy}>退出其他设备</Button>{user.role==='admin'&&<p><Link className="text-button" to="/admin">打开管理后台 ↗</Link></p>}</Card></div><Card className="panel"><h2>最近使用记录</h2><p className="muted">最近 30 条操作 · 时间为北京时间</p>{usage.isPending?<p role="status">加载中…</p>:usage.error?<p role="alert">使用记录加载失败<Button className="text-button" onClick={()=>void usage.refetch()}>重试</Button></p>:<div className="table-scroll"><Table><thead><tr><th>操作</th><th>时间</th><th>状态</th></tr></thead><tbody>{usage.data?.events.map(e=><tr key={e.id}><td>{actionNames[e.action]||e.action}</td><td>{formatTime(e.created_at)}</td><td>{e.status<400?'成功':'未完成'}</td></tr>)}</tbody></Table>{!usage.data?.events.length&&<p className="muted">暂无使用记录</p>}</div>}</Card></main></div>;
}
