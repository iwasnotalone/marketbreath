import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileStrategy} from '../strategy/ai-strategy-compiler.ts';
import {aiBacktestSchema} from '../strategy/ai-strategy-spec.ts';

const root=fileURLToPath(new URL('../../../',import.meta.url));
type WorkerResult = Record<string,unknown>;
type WorkerEvent = {event:'result'; result:WorkerResult} | {event:'error'|'progress'; message:string};

export function calculateAi(
  task:{input:Record<string,unknown>}, signal:AbortSignal, onProgress:(message:string)=>void=()=>{}
):Promise<WorkerResult & {artifactId:string}> {
  signal.throwIfAborted();
  // Only this compiler can supply executable code; client code/paths are never accepted.
  const allowed=Object.fromEntries(Object.keys(aiBacktestSchema.shape).map(k=>[k,task.input[k]]));
  const input=aiBacktestSchema.parse(allowed),compiled=compileStrategy(input.spec);
  if(compiled.codeHash!==input.codeHash)throw Error('策略代码版本不一致，请重新生成版本');
  const artifactId=randomUUID();
  return new Promise((resolve,reject)=>{
    const env:NodeJS.ProcessEnv={};
    for(const key of ['PATH','SystemRoot','WINDIR','TEMP','TMP','HOME','USERPROFILE','LOCALAPPDATA','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','SSL_CERT_FILE']){
      if(process.env[key])env[key]=process.env[key];
    }
    Object.assign(env,{PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',DATA_DIR:path.resolve(process.env.DATA_DIR||path.join(root,'data')),OMP_NUM_THREADS:'1'});
    const python=process.env.AKQUANT_PYTHON_BIN||process.env.PYTHON_BIN||(process.platform==='win32'?'python':'python3');
    const child=spawn(python,['scripts/ai_backtest_worker.py'],{cwd:root,windowsHide:true,env,stdio:['pipe','pipe','pipe']});
    let result:WorkerResult|undefined,error:string|undefined,bytes=0;
    const kill=()=>child.kill();
    signal.addEventListener('abort',kill,{once:true});
    const timer=setTimeout(()=>{error='AI 策略回测超过 180 秒，已停止';kill();},180000);
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',kill);};
    child.stdout.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>8*1024*1024){error='回测输出超过限制';kill();}
    });
    child.stderr.resume();
    createInterface({input:child.stdout}).on('line',line=>{
      try{
        const e:WorkerEvent=JSON.parse(line);
        if(e.event==='result')result=e.result;
        else if(e.event==='error')error=e.message;
        else if(e.event==='progress')void onProgress(e.message);
      }catch{}
    });
    child.on('error',()=>{
      cleanup();
      reject(Error('无法启动 AKQuant Python，请配置 AKQUANT_PYTHON_BIN 并安装 requirements-ai.txt'));
    });
    child.on('close',code=>{
      cleanup();
      if(signal.aborted)return reject(Error('任务已取消'));
      if(code!==0||error||!result)return reject(Error(error||'AKQuant 回测失败'));
      resolve({...result,artifactId});
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({input,code:compiled.code,artifactId}));
  });
}
