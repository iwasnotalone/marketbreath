import {Sun,Moon} from 'lucide-react';
import {Button} from './components/ui/controls';
import {useSyncExternalStore} from 'react';
const subscribe=(notify:()=>void)=>{window.addEventListener('theme-change',notify);window.addEventListener('storage',notify);return ()=>{window.removeEventListener('theme-change',notify);window.removeEventListener('storage',notify);};};
function snapshot(){return document.documentElement.dataset.theme==='dark'?'dark':'light';}
export function useTheme(){return useSyncExternalStore(subscribe,snapshot);}
export function ThemeToggle(){const theme=useTheme();function toggle(){const next=theme==='dark'?'light':'dark';document.documentElement.dataset.theme=next;try{localStorage.setItem('fupan-theme',next);}catch{}window.dispatchEvent(new Event('theme-change'));}return <Button className="theme-toggle" aria-label={theme==='dark'?'切换浅色主题':'切换深色主题'} title={theme==='dark'?'切换浅色':'切换深色'} onClick={toggle}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>}</Button>;}