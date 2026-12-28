// 兼容壳：形态扫描逻辑已迁入 modules/research 严格 TS 服务，本文件仅保留
// 原导出符号供专项测试与历史调用方使用。生产路由已由 StudyController 原生接管。
import { runShapePool, StudyRunner } from './modules/research/study.runner.ts';
import { ShapeService, localLimit } from './modules/research/shape.service.ts';

export { runShapePool };

export function createShapePool({ run = runShapePool, now = Date.now, rateLimit = localLimit(now) } = {}) {
  const runner = new StudyRunner();
  runner.shape = run;
  const service = new ShapeService(runner, now, rateLimit);
  return (req, res) => service.handle(req, res);
}
