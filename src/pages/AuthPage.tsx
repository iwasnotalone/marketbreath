import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, Input } from '../components/ui/controls';
import { api } from '../research';
import { safeNext, useAuth } from '../auth';
import { ThemeToggle } from '../theme';

export default function AuthPage({ register = false }: { register?: boolean }) {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const suffix = params.has('next') ? `?next=${encodeURIComponent(next)}` : '';
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (auth.data?.user) return <Navigate to={next} replace />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (register && password !== confirmation) {
      setError('两次输入的密码不一致。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (register) {
        await api('/api/auth/register', { phone, password });
        setPassword('');
        setConfirmation('');
        navigate(`/login${suffix}`, { replace: true, state: { registrationSubmitted: true } });
        return;
      }
      await api('/api/auth/login', { phone, password });
      window.location.assign(next);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return <main className="auth-screen">
    <div className="auth-theme"><ThemeToggle /></div>
    <Card className="auth-card">
      <header className="signin-intro">
        <Link className="auth-logo" to="/" aria-label="复盘啦首页"><span className="brand-mark">复</span><span>复盘啦</span></Link>
        <h1>{register ? '注册账号' : '登录复盘啦'}</h1>
        {register && <p className="muted">密码为 8 至 128 个字符。</p>}
        {register && <p className="auth-hint">已注册手机号请直接用原密码登录，重复注册不会设密或改密，无密码请联系管理员。</p>}
        {!register && location.state?.registrationSubmitted && <p role="status" className="auth-hint">已提交。已注册手机号请直接用原密码登录，重复注册不会设密或改密，无密码请联系管理员。</p>}
      </header>
      <form className="research-form" onSubmit={submit}>
        <label>手机号<Input type="tel" autoComplete="username" inputMode="numeric" pattern="1[3-9][0-9]{9}" maxLength={11}
          value={phone} onChange={e => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} required /></label>
        <label>密码<Input type="password" autoComplete={register ? 'new-password' : 'current-password'}
          minLength={register ? 8 : undefined} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        {register && <label>确认密码<Input type="password" autoComplete="new-password" minLength={8} maxLength={128}
          value={confirmation} onChange={e => setConfirmation(e.target.value)} required /></label>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <Button type="submit" className="primary" disabled={busy}>{register ? '注册' : '登录'}</Button>
      </form>
      <p className="auth-switch">{register ? '已有账号？' : '还没有账号？'}
        <Link to={(register ? '/login' : '/register') + suffix}>{register ? '登录' : '注册'}</Link>
      </p>
      <p className="auth-note muted">忘记密码或旧账号未设置密码？请联系管理员重置密码。</p>
    </Card>
  </main>;
}
