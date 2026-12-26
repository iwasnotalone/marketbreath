// 兼容壳：反向研究逻辑已迁入 modules/research 严格 TS 服务，本文件仅保留
// 原导出符号供专项测试与历史调用方使用。生产路由已由 StudyController 原生接管。
import { runStudy, StudyRunner } from './modules/research/study.runner.ts';
import { StudyService, localLimit } from './modules/research/study.service.ts';

export { runStudy };

export function createReverseStudy({ run = runStudy, rateLimit = localLimit() } = {}) {
  const runner = new StudyRunner();
  runner.reverse = run;
  const service = new StudyService(runner, rateLimit);
  return (req, res) => service.handle(req, res);
}
