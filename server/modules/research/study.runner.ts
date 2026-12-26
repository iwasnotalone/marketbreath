import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ReverseRequest, ShapeRequest } from './study.types.ts';

const reverseScript = fileURLToPath(new URL('../../../scripts/reverse_study.py', import.meta.url));
const shapeScript = fileURLToPath(new URL('../../../scripts/shape_pool.py', import.meta.url));

export type RunOptions = { args?: string[]; timeout?: number };

// 子进程执行 Python 计算：UTF-8 stdin/stdout，超时 SIGKILL，1MB 输出上限。
// worker 早退（未读 stdin 就关闭管道）时杀掉进程，避免 JSON.parse 拿到半截输出。
function runPython(body: unknown, args: string[], timeout: number): Promise<unknown> {
  const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  return new Promise((resolve, reject) => {
    const child = execFile(python, args, {
      windowsHide: true, timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); }
      catch (parseError) { reject(parseError); }
    });
    child.stdin?.on('error', () => child.kill('SIGKILL'));
    child.stdin?.end(JSON.stringify(body));
  });
}

export function runStudy(body: ReverseRequest, { args = [reverseScript], timeout = 60_000 }: RunOptions = {}): Promise<unknown> {
  return runPython(body, args, timeout);
}

export function runShapePool(body: ShapeRequest, { args = [shapeScript], timeout = 90_000 }: RunOptions = {}): Promise<unknown> {
  return runPython(body, args, timeout);
}

// 依赖注入点：生产走真实 Python worker，测试可用夹具覆盖 reverse/shape。
export class StudyRunner {
  reverse: (body: ReverseRequest) => Promise<unknown> = runStudy;
  shape: (body: ShapeRequest) => Promise<unknown> = runShapePool;
}
