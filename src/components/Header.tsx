import {useEffect, useState} from 'react';
import {Link, NavLink, useLocation} from 'react-router-dom';
import {Dialog} from 'radix-ui';
import {
  ArrowUpRight, BookOpen, ChartCandlestick, ChartNoAxesCombined, ChevronRight,
  CircleUserRound, CodeXml, Ellipsis, FlaskConical, Layers, ListFilter,
  MessageSquareText, MessagesSquare, ShieldCheck, X, type LucideIcon,
} from 'lucide-react';
import {useAuth} from '../auth';
import {ThemeToggle} from '../theme';
import {Button} from './ui/controls';

type Destination = {to: string; label: string; icon: LucideIcon; primary?: boolean; admin?: boolean};
const groups: {title: string; items: Destination[]}[] = [
  {title: '行情与研究', items: [
    {to: '/analysis', label: '股票分析', icon: MessagesSquare, primary: true},
    {to: '/', label: '市场广度', icon: ChartCandlestick, primary: true},
    {to: '/daily-picks', label: '每日选股', icon: ListFilter},
    {to: '/analysis?lab=reverse', label: '量化研究室', icon: FlaskConical},
  ]},
  {title: '策略与回测', items: [
    {to: '/backtest', label: '策略回测', icon: ChartNoAxesCombined, primary: true},
    {to: '/ai-strategies', label: 'AI 策略编写', icon: CodeXml, primary: true},
    {to: '/strategies', label: '我的策略', icon: Layers},
  ]},
  {title: '个人空间', items: [
    {to: '/knowledge', label: '我的知识库', icon: BookOpen},
    {to: '/feedback', label: '用户反馈', icon: MessageSquareText},
    {to: '/account', label: '个人中心', icon: CircleUserRound},
    {to: '/admin', label: '管理后台', icon: ShieldCheck, admin: true},
  ]},
];

export function Header() {
  const user = useAuth().data?.user;
  const {pathname, search} = useLocation();
  const analysis = pathname.replace(/\/$/, '') === '/analysis';
  const lab = analysis && new URLSearchParams(search).get('lab') === 'reverse';
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  useEffect(() => setOpen(false), [pathname, search]);
  useEffect(() => {
    if (!open) return;
    const mobile = window.matchMedia('(max-width: 720px)');
    const onResize = () => { if (!mobile.matches) setOpen(false); };
    mobile.addEventListener('change', onResize);
    return () => mobile.removeEventListener('change', onResize);
  }, [open]);

  function links(sheet: boolean) {
    return groups.map(({title, items}) => (
      <div key={title} className="rail-group" role="group" aria-label={title}>
        <span className="rail-caption" aria-hidden="true">{title}</span>
        {items.map(({to, label, icon: Icon, primary, admin}) => {
          if ((sheet && primary) || (admin && user?.role !== 'admin')) return null;
          const className = primary ? undefined : 'is-secondary';
          const content = <><Icon aria-hidden="true" size={18}/><span>{label}</span></>;
          // NavLink matches the pathname only; the lab shares /analysis.
          if (to.startsWith('/analysis')) {
            const active = primary ? analysis && !lab : lab;
            return <Link key={to} to={to} onClick={close} aria-current={active ? 'page' : undefined}
              className={`${className ?? ''}${active ? ' active' : ''}`}>{content}</Link>;
          }
          return <NavLink key={to} to={to} end={to === '/'} className={className} onClick={close}>{content}</NavLink>;
        })}
      </div>
    ));
  }

  function account(sheet: boolean) {
    return <Link className={sheet ? 'nav-sheet-account' : 'account-link'} to={user ? '/account' : '/login'} onClick={close}>
      {user ? <><span className="avatar-small">{user.nickname.slice(0, 1)}</span><span>{user.nickname}</span><ChevronRight size={15} aria-hidden="true"/></>
        : <>登录 / 注册 <ArrowUpRight size={16} aria-hidden="true"/></>}
    </Link>;
  }

  return <aside className="app-sidebar finance-rail">
    <div className="sidebar-brand">
      <Link className="brand" to="/"><span className="brand-mark">复</span><span>复盘啦<small>FUPANLA</small></span></Link>
      <div className="mobile-theme"><ThemeToggle/></div>
    </div>
    <nav className="app-nav" aria-label="主导航">
      {links(false)}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <Button className="nav-more" type="button" aria-label="更多"><Ellipsis aria-hidden="true"/>更多</Button>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="nav-sheet-backdrop"/>
          <Dialog.Content className="nav-sheet finance-sheet" aria-describedby={undefined}>
            <div className="nav-sheet-header">
              <Dialog.Title>更多导航</Dialog.Title>
              <Dialog.Close asChild><Button type="button" className="nav-sheet-close" aria-label="关闭更多导航"><X aria-hidden="true" size={19}/></Button></Dialog.Close>
            </div>
            {links(true)}
            <div className="rail-settings">
              {account(true)}
              <div className="nav-sheet-theme"><span>外观</span><ThemeToggle/></div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </nav>
    <div className="sidebar-bottom">
      <div className="sidebar-appearance"><span>外观</span><ThemeToggle/></div>
      {account(false)}
    </div>
  </aside>;
}
