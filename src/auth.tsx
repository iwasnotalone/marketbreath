import {Button} from './components/ui/controls';
import {useQuery} from '@tanstack/react-query';
import {Navigate,useLocation} from 'react-router-dom';
import type {ReactNode} from 'react';
import {api} from './research';
export type User={id:string;phone:string|null;role:string;nickname:string;createdAt:string};
export function useAuth(){return useQuery({queryKey:['auth'],queryFn:()=>api<{user:User|null}>('/api/auth/me'),staleTime:30000,retry:1});}
export function RequireAuth({children}:{children:ReactNode}){const auth=useAuth();const location=useLocation();if(auth.isPending)return <div className="empty" role="status">正在恢复登录状态…</div>;if(auth.error)return <div className="empty"><p>暂时无法连接服务</p><Button className="primary" onClick={()=>void auth.refetch()}>重新连接</Button></div>;if(!auth.data?.user)return <Navigate to={'/login?next='+encodeURIComponent(location.pathname)} replace/>;return children;}
export function safeNext(value:string|null){return value&&['/analysis','/backtest','/account','/admin','/knowledge','/strategies','/operations','/'].includes(value)?value:'/analysis';}