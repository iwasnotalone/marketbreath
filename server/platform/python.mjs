import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {calculateAi} from '../modules/backtest/execution.service.ts';
const root=fileURLToPath(new URL('../../',import.meta.url));
export function calculate(task,signal,onProgress) {
  if(task.kind==='backtest'&&task.input.strategyType==='ai')return calculateAi(task,signal,onProgress);
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(signal.reason);
    const child=spawn(process.env.PYTHON_BIN||(process.platform==='win32'?'python':'python3'),['scripts/research_worker.py'],{cwd:root,windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'},stdio:['pipe','pipe','pipe']});
    let result,error;const abort=()=>child.kill();signal.addEventListener('abort',abort,{once:true});
    const timeout=setTimeout(()=>{error='行情采集或计算超时（180 秒）';child.kill();},180000);
    child.stderr.resume();
    createInterface({input:child.stdout}).on('line',line=>{try{const event=JSON.parse(line);if(event.event==='result')result=event.result;else if(event.event==='error')error=event.message;else if(event.event==='progress')void onProgress(event.message);}catch{}});
    const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener('abort',abort);};
    child.on('error',()=>{cleanup();reject(Error('无法启动 Python，请检查 PYTHON_BIN 和依赖'));});
    child.on('close',code=>{cleanup();if(signal.aborted)return reject(signal.reason);if(code!==0||!result)return reject(Error(error||'Python 计算失败'));resolve(result);});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({kind:task.kind,input:task.input}));
  });
}
