import {useEffect,useState} from 'react';
import {NavLink,Link,useLocation} from 'react-router-dom';
import {useAuth} from '../auth';
import {ThemeToggle} from '../theme';
function Icon({kind}:{kind:string}){return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{kind==='market'?<><path d="M4 20V10m8 10V4m8 16v-7"/></>:kind==='chat'?<path d="M4 5h16v12H9l-5 4V5Z"/>:kind==='backtest'?<><path d="M4 19h16M5 15l5-6 4 3 5-8"/><path d="M15 4h4v4"/></>:<><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>}</svg>;}
export function Header(){
  const auth=useAuth();
  const {pathname,search}=useLocation();
  const analysis=pathname.replace(/\/$/,'')==='/analysis';
  const lab=analysis&&new URLSearchParams(search).get('lab')==='reverse';
  const [open,setOpen]=useState(false);
  const close=()=>setOpen(false);
  // 面板展开时锁滚动、支持 Esc 关闭；关闭（含组件卸载）时移除 body 类名，不留残余状态
  useEffect(()=>{
    if(!open)return;
    document.body.classList.add('nav-sheet-open');
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape')setOpen(false);};
    document.addEventListener('keydown',onKey);
    return ()=>{document.body.classList.remove('nav-sheet-open');document.removeEventListener('keydown',onKey);};
  },[open]);
  const user=auth.data?.user;
  const isAdmin=user?.role==='admin';
  const picksLink=<NavLink to="/daily-picks" className="is-secondary" onClick={close}><Icon kind="market"/><span>每日选股</span></NavLink>;
  const labLink=<Link to="/analysis?lab=reverse" className={`is-secondary${lab?' active':''}`} aria-current={lab?'page':undefined} onClick={close}>
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M8 3h8m-6 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10"/></svg>
    <span>量化研究室</span>
  </Link>;
  return <aside className="app-sidebar">
    <div className="sidebar-brand">
      <Link className="brand" to="/"><span className="brand-mark">复</span><span>复盘啦<small>FUPANLA</small></span></Link>
      <div className="mobile-theme"><ThemeToggle/></div>
    </div>
    <nav className="app-nav" aria-label="主导航">
      {/* 一级入口顺序固定：e2e 断言 .app-nav a 的第一个仍是「股票分析」 */}
      <Link to="/analysis" className={analysis&&!lab?'active':undefined} aria-current={analysis&&!lab?'page':undefined}><Icon kind="chat"/><span>股票分析</span></Link>
      <NavLink to="/" end><Icon kind="market"/><span>市场广度</span></NavLink>
      <NavLink to="/backtest"><Icon kind="backtest"/><span>策略回测</span></NavLink>
      <NavLink to="/ai-strategies"><Icon kind="backtest"/><span>AI 策略编写</span></NavLink>
      {/* 二级入口：桌面端仍留在 nav 内（由 CSS 决定显隐），移动端收进上滑面板 */}
      {picksLink}{labLink}
      <NavLink to="/strategies" className="is-secondary"><Icon kind="backtest"/><span>我的策略</span></NavLink>
      <NavLink to="/knowledge" className="is-secondary"><Icon kind="chat"/><span>我的知识库</span></NavLink>
      <NavLink to="/feedback" className="is-secondary"><Icon kind="chat"/><span>用户反馈</span></NavLink>
      <NavLink to="/account" className="is-secondary"><Icon kind="account"/><span>个人中心</span></NavLink>
      {isAdmin&&<NavLink to="/admin" className="is-secondary"><Icon kind="market"/><span>管理后台</span></NavLink>}
      <button type="button" className="nav-more" aria-label="更多" aria-expanded={open} aria-controls="nav-sheet" onClick={()=>setOpen(v=>!v)}>更多</button>
    </nav>
    {open&&<>
      <div className="nav-sheet-backdrop" onClick={close}/>
      <div id="nav-sheet" className="nav-sheet" role="dialog" aria-label="更多导航">
        {picksLink}{labLink}
        <NavLink to="/strategies" className="is-secondary" onClick={close}><Icon kind="backtest"/><span>我的策略</span></NavLink>
        <NavLink to="/knowledge" className="is-secondary" onClick={close}><Icon kind="chat"/><span>我的知识库</span></NavLink>
        <NavLink to="/feedback" className="is-secondary" onClick={close}><Icon kind="chat"/><span>用户反馈</span></NavLink>
        <NavLink to="/account" className="is-secondary" onClick={close}><Icon kind="account"/><span>个人中心</span></NavLink>
        {isAdmin&&<NavLink to="/admin" className="is-secondary" onClick={close}><Icon kind="market"/><span>管理后台</span></NavLink>}
        <div className="nav-sheet-divider" aria-hidden="true"/>
        {user?<Link className="nav-sheet-account" to="/account" onClick={close}><span className="avatar-small">{user.nickname.slice(0,1)}</span><span>{user.nickname}</span></Link>:<Link className="nav-sheet-account" to="/login" onClick={close}>登录 / 注册</Link>}
        <div className="nav-sheet-theme"><span>外观</span><ThemeToggle/></div>
        <button type="button" className="nav-sheet-close" aria-label="关闭更多导航" onClick={close}>关闭</button>
      </div>
    </>}
    <div className="sidebar-bottom">
      <div className="sidebar-appearance"><span>外观</span><ThemeToggle/></div>
      {user?<Link className="account-link" to="/account"><span className="avatar-small">{user.nickname.slice(0,1)}</span><span>{user.nickname}</span></Link>:<Link className="account-link" to="/login">登录 / 注册 ↗</Link>}
    </div>
  </aside>;
}