import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

export const execute=promisify(execFile);
export const runner=fileURLToPath(new URL('../../../scripts/lab_runner.py',import.meta.url));

export function pythonEnv({sandbox=false}={}){
  const env={PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'};
  const keys=['PATH','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR'];
  // lab_windows.launch 构造 AppContainer 环境需要这两个变量，预检不继承。
  if(sandbox&&process.platform==='win32')keys.push('LOCALAPPDATA','USERPROFILE');
  for(const key of keys){
    if(process.env[key])env[key]=process.env[key];
  }
  return env;
}

// Python 自己先按契约回收沙箱。外层看门狗保留额外清理时间，最后由 execFile 硬终止运行器。
export async function terminateRunner(child){
  if(!child.pid||child.exitCode!=null||child.signalCode!=null)return;
  try{
    if(process.platform==='win32'){
      await execute(path.join(process.env.SYSTEMROOT,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{
        windowsHide:true,env:pythonEnv(),timeout:3000,killSignal:'SIGKILL',
      });
    }else if(process.platform==='linux'){
      // Python 子进程独立启动 session，单杀父进程或父进程组都不会回收它。
      const children=await readFile(`/proc/${child.pid}/task/${child.pid}/children`,'utf8');
      for(const pid of children.trim().split(/\s+/).map(Number).filter(pid=>pid>1)){
        try{process.kill(-pid,'SIGKILL');}catch{try{process.kill(pid,'SIGKILL');}catch{}}
      }
    }
  }catch{/* 进程可能已经退出 */}
  finally{child.kill('SIGKILL');}
}

// 只编译不执行，拦截截断的模型脚本。
export async function checkScriptSyntax(code,{exec=execute}={}){
  const python=process.env.PYTHON_BIN||(process.platform==='win32'?'python':'python3');
  const probe=exec(python,['-I','-S','-X','utf8','-c','import sys;compile(sys.stdin.read(),"<lab>","exec")'],{
    encoding:'utf8',timeout:10_000,killSignal:'SIGKILL',maxBuffer:64*1024,windowsHide:true,env:pythonEnv(),
  });
  probe.child.stdin.on('error',()=>probe.child.kill('SIGKILL')).end(code);
  await probe;
}
