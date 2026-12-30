import { routeSkills } from './agent-skill-router.mjs';

const domains = [
  ['frontend', /^(?:src|e2e)\//, /前端|前后端|页面|看板|图表|frontend|\bui\b/i],
  ['backend', /^server\//, /后端|接口|服务端|数据库|计费|权限|鉴权|backend|billing|\b(?:auth|api)\b/i],
  ['quant', /^scripts\/.*\.py$/, /量化|回测|选股|采集|计算|结算|未来数据|python|quant|backtest/i],
  ['devops', /^(?:scripts\/.*\.[cm]?js|\.agents\/|\.github\/|compose|Dockerfile)/, /部署|协作|门禁|harness|devops/i]
];
const risk = /权限|鉴权|计费|成交|结算|资金|未来数据|迁移|沙箱|隔离|密钥|安全|permission|billing|settlement|ledger|look[-_ ]?ahead|migration|sandbox|security/i;
const assignment = (role, tier) => ({ role, tier, fork_turns: 'none', returnTokens: 400 });

export function planTask({ title = '', files = [], impact = {}, route }) {
  // Empty diffs force impact to wide verification. Estimate staffing separately.
  const scope = files.length ? route ?? routeSkills(title, files, impact) : routeSkills(title);
  const paths = files.map(file => file.replaceAll('\\', '/').replace(/^\.\//, ''))
    .filter(file => !/\.(mdx?|rst|txt)$/i.test(file));
  const roles = domains.filter(([, path, hint]) => paths.length
    ? paths.some(file => path.test(file)) : hint.test(title)).map(([role]) => role);
  const high = scope.critical || (scope.kind !== 'docs' && (
    /破坏性迁移|资金结算|未来数据|权限校验|计费逻辑/.test(title) ||
    (risk.test(title) && /逻辑|划转|扣款|计算|校验|授权|执行|提交|transfer|authorize|execute/i.test(title)) ||
    (scope.level !== 'S' && (risk.test(title) || paths.some(file => risk.test(file))))
  ));
  const cross = scope.kind !== 'docs' && roles.length > 1;
  const level = scope.level === 'XL' ? 'XL' : high || cross ? 'L' : scope.level;
  const parallel = level === 'L' || level === 'XL';
  const provisional = !files.length || (parallel && !roles.length);
  const tier = high || level === 'XL' ? '强推理' : level === 'S' ? '经济' : '标准编程';
  return {
    level, mode: parallel ? 'parallel' : 'solo', provisional,
    reason: (high ? '关键业务' : cross ? '跨域' : scope.kind) +
      (provisional ? '，明确写入范围后用 resume 重估' : ''),
    implementation: parallel ? (roles.length ? roles : ['待定']).map(role => assignment(role, tier))
      : [{ role: 'coordinator', tier, returnTokens: 300 }],
    afterImplementation: parallel ? [assignment('reviewer', tier), assignment('qa', high ? '标准编程' : '经济')] : [],
    escalate: '契约冲突、需扩大写入范围或同因连续失败两次时，带证据交主 Agent，仅重派阻塞部分'
  };
}
