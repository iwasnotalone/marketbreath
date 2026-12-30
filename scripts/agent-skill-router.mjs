const documentation = /(?:^|\/)docs?\/|\.(?:mdx?|rst|txt)$/i;
const testFile = /(?:^|\/)(?:__tests__|tests?|e2e|specs?|fixtures)\/|(?:^|\/)test_|[._-](?:tests?|spec)\./i;
const style = /\.(?:s?css|sass|less|styl|svg)$/i;
const view = /\.(?:[jt]sx|vue|html|svelte)$/i;
const business = /\b(?:auth|authentication|authorization|login|billing|payments?|credits?|orders?|accounts?|tenant|daily ?picks?|trad(?:e|ing) rules?|backtesting|backtest|akquant|quant(?:itative)? engine|ai strategy (?:spec|compiler)|research worker|lab (?:runner|runtime))\b/i;
const businessCN = /登录|注册|鉴权|认证|权限|计费|支付|充值|额度|积分|订单|下单|账[号户]|帐号|租户隔离|选股|每日推荐|交易规则|回测|量化引擎/;

function sensitive(text) {
  const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_/]+/g, ' ');
  return business.test(words) || businessCN.test(words);
}

export function routeSkills(title, files = [], impact = {}) {
  const paths = [...new Set(files.map(file => file.replaceAll('\\', '/')))];
  const docs = paths.length ? paths.every(file => documentation.test(file))
    : /文档|说明书|\b(?:docs?|readme|documentation)\b/i.test(title);
  const verify = 'verification-before-completion';
  if (docs) return { level: 'S', kind: 'docs', skills: [verify], critical: false, debug: false };

  // Impact modules include title hints, not proof of a production change.
  const changed = paths.filter(file => !documentation.test(file) && !testFile.test(file));
  const debug = /修复|修正|纠正|排查|报错|异常|故障|失效|崩溃|失败|错误|缺陷|\b(?:bug(?:fix)?|fix(?:es|ed|ing)?|hotfix|debug|crash|regression|broken|error)\b/i.test(title);
  const visual = /样式|间距|颜色|字号|文案|对齐|布局|按钮|\b(?:ui|css|spacing|padding|margin|color|style|layout|copy|typo)\b/i.test(title);
  const design = /架构|跨模块|大型|设计|重构整个|\b(?:architecture|redesign|large|cross-module|design)\b/i.test(title);
  const critical = paths.length ? changed.some(file => !style.test(file) && !view.test(file) && sensitive(file))
    : sensitive(title) && (!visual || debug || design);
  const small = !debug && !design && !critical && (paths.length
    ? changed.length > 0 && changed.every(file => style.test(file) || (visual && view.test(file)))
    : visual);
  if (small) return { level: 'S', kind: 'ui-small', skills: [verify], critical, debug };

  const review = /重构|审查|评审|审阅|\b(?:refactor(?:ing)?|review)\b/i.test(title);
  const feature = /新增|增加|实现|新建|添加|支持|设计|\b(?:feat|feature|add|implement|build|create|design)\b/i.test(title);
  const kind = debug ? 'bugfix' : review ? 'refactor' : feature ? 'feature' : 'task';
  const level = impact.level === 'XL' ? 'XL' : design || critical || impact.level === 'L' ? 'L' : 'M';
  const skills = [];
  if (debug) skills.push('systematic-debugging');
  if (design || impact.level === 'L' || level === 'XL') skills.push('brainstorming', 'writing-plans');
  if (debug || critical || (kind === 'feature' && (!paths.length || changed.length))) skills.push('test-driven-development');
  if (review) skills.push('requesting-code-review');
  skills.push(verify);
  return { level, kind, skills, critical, debug };
}

// Only fixed names may become paths; titles are classification hints, never filenames.
export function routePstack(title, route, stage = 'work') {
  if (route.level === 'S' || stage === 'quick') return [];
  const refs = (...names) => names.map(name => `.agents/pstack/skills/${name}/SKILL.ref.md`);
  const sequence = 'principle-sequence-verifiable-units';
  const behavior = 'principle-test-behavior-not-implementation';
  if (stage === 'delivery') return refs('principle-prove-it-works');
  if (route.debug) return refs('principle-fix-root-causes', 'tdd');
  if (/迁移|切换框架|\bmigrat(?:e|ing|ion)s?\b/i.test(title)) {
    return refs('principle-migrate-callers-then-delete-legacy-apis', 'blast-radius');
  }
  if (route.kind === 'refactor') return refs('blast-radius', behavior);
  if (/并行|多智能体|多\s*agent|\b(?:parallel|swarm|multi[- ]agent)\b/i.test(title)) return refs('swarm', sequence);
  if (route.skills.includes('brainstorming')) return refs('sharpen', sequence);
  if (route.kind === 'feature' || route.critical) return refs('tdd', behavior);
  return refs('how');
}

export function pstackWorkflow(title, route) {
  if (route.level === 'S') return { work: [], delivery: [] }
  const root = '.agents/pstack/skills'
  const ref = name => root + '/' + name + '/SKILL.ref.md'
  const perf = /性能|耗时|吞吐|延迟|加速|基准测试|benchmark|latency|performance/i.test(title)
  const book = route.debug ? 'bug-fix' : perf ? 'perf-issue'
    : route.kind === 'feature' ? 'feature' : route.kind === 'refactor' ? 'refactoring' : 'investigation'
  const work = [root + '/poteto-mode/playbooks/' + book + '.md', '.agents/protocols/business-checks.md']
  if (route.skills.includes('test-driven-development')) work.push(ref('tdd'))
  if (/架构|选型|多方案|比较方案|方案对比|architecture|arena|trade-?offs?/i.test(title)) work.push(ref('arena'))
  if (perf) work.push(ref('benchmark-checklist'))
  if (/状态机|流转|队列|订单|计费|额度|重试|幂等|statechart|state machine|queue|order|billing|credit|retry/i.test(title)) work.push(ref('statechart'))
  return { work, delivery: ['unslop', 'interrogate'].map(ref) }
}
