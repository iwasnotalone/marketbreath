const rules = {
  'daily-picks': {
    hint: /选股|尾盘|每日推荐|daily[- ]?picks/i,
    path: /^(?:src\/(?:pages\/)?daily-?picks|server\/modules\/daily-picks\/|scripts\/(?:test_)?daily_|e2e\/daily-picks)/i,
    context: ['server/modules/daily-picks/daily-picks.controller.ts', 'scripts/daily_picks.py', 'src/pages/DailyPicksPage.tsx'],
    tests: ['modules/daily-picks/tests/daily-picks'], python: 'test_daily_*.py', spec: 'daily-picks'
  },
  breadth: {
    hint: /广度|看板|盘中|采集|breadth/i,
    path: /^(?:src\/(?:components\/)?(?:breadth|intraday)|server\/modules\/breadth\/|scripts\/(?:breadth-|(?:test_)?collect)|e2e\/(?:dashboard|intraday))/i,
    context: ['src/components/BreadthChart.tsx', 'scripts/collect_month.py', 'scripts/breadth-scheduler.mjs'],
    tests: ['modules/breadth/tests/breadth-scheduler', 'modules/breadth/tests/intraday', 'modules/breadth/tests/data'], python: 'test_collect*.py', spec: 'dashboard'
  },
  ai: {
    hint: /\bai\b|智能体|模型|对话|策略生成|人工智能/i,
    path: /^(?:server\/(?:ai-|agent\/|modules\/(?:strategy|research)\/|chat-|free-chat)|src\/(?:(?:pages|components)\/)?(?:AiStrategy|AiBacktest|AiPerformance|GenerateStrategy|AgentMetrics|ai-|agent-insights)|scripts\/(?:test_)?(?:ai_|agent_tools)|e2e\/(?:ai-|chat\.|agent-tools))/i,
    context: ['src/pages/AiStrategyPage.tsx', 'server/modules/strategy/ai-strategy-spec.ts', 'server/agent/research-agent.ts'],
    tests: ['modules/strategy/tests/ai-strategies', 'modules/strategy/tests/ai-performance', 'agent/tests/agent-tools', 'agent/tests/agent-graph', 'agent/tests/agent-model', 'agent/tests/agent-node', 'modules/research/tests/chat-context', 'modules/research/tests/chat-models', 'tests/free-chat'],
    python: 'test_ai_*.py', spec: 'ai-strategy'
  },
  'auth-billing': {
    hint: /登录|注册|鉴权|认证|权限|计费|支付|充值|额度|积分|账户|账号|auth|billing/i,
    path: /^(?:server\/(?:platform\/(?:auth|billing|credit|account|admin|request-quota)|modules\/(?:auth|billing|admin|feedback)\/)|src\/(?:(?:pages|components)\/)?(?:auth|billing|credit|account|admin)|e2e\/(?:auth|billing|credits|admin))/i,
    context: ['server/platform/auth.mjs', 'server/modules/billing/billing.controller.ts'],
    tests: ['modules/auth/tests/auth', 'modules/billing/tests/billing', 'tests/billing-integration', 'modules/billing/tests/request-quota'], spec: 'auth'
  },
  harness: {
    hint: /协作|协调器|工作树|任务队列|多\s*agent|harness|门禁/i,
    path: /^(?:scripts\/agent-|\.agents\/|specs\/)/,
    context: ['.agents/README.md', 'scripts/agent-coordinator.mjs']
  },
  docs: { hint: /文档|说明书|readme/i, path: /\.mdx?$/i, context: ['README.md'] }
};

const python = pattern => ['python', '-m', 'unittest', 'discover', '-s', 'scripts', '-p', pattern];
const names = Object.keys(rules);

export function plan(title = '', files = []) {
  const touched = new Set();
  const specs = new Set();
  let ui = false;
  let board = false;
  for (const raw of files) {
    const file = raw.replaceAll('\\', '/').replace(/^\.\//, '');
    const name = file.split('/').includes('..') ? 'shared' :
      names.findLast(key => rules[key].path.test(file)) ?? 'shared';
    touched.add(name);
    if (name === 'docs') continue;
    board ||= file.startsWith('scripts/agent-board');
    if (!/^(src|e2e)\//.test(file)) continue;
    ui = true;
    const exact = /^e2e\/([\w-]+)\.spec\.ts$/.exec(file);
    if (exact) specs.add(exact[1]);
    else if (name === 'shared') specs.add('dashboard');
    else if (/AiBacktestChart|ai-chart/i.test(file)) specs.add('ai-chart');
    else if (/credit|billing/i.test(file)) specs.add('credits');
    else if (/intraday/i.test(file)) specs.add('intraday');
    else if (/agent-insights|agent-tools/i.test(file)) specs.add('agent-tools');
    else specs.add(rules[name].spec);
  }

  // Hints expand reading and risk, never the executable argument list.
  const modules = names.filter(key => touched.has(key) || rules[key].hint.test(title));
  const context = modules.flatMap(key => rules[key].context);
  const wide = touched.has('shared') || !files.length;
  if (touched.has('shared')) modules.push('shared');
  if (!context.length) context.push('AGENTS.md');
  const active = [...touched].filter(key => key !== 'docs');
  const high = wide || modules.includes('auth-billing') || /迁移|安全|沙箱|隔离|密钥|数据库|migration|sandbox/i.test([title, ...files].join(' '));
  const level = active.length >= 3 ? 'XL' : high || active.length > 1 ? 'L' : active.length ? 'M' : 'S';
  const commands = [];
  if (wide) commands.push(['npm', 'run', 'verify']);
  else if (!active.length) commands.push(['git', 'diff', '--check', 'HEAD']);
  else {
    if (ui) commands.push(['npm', 'run', 'build']);
    if (touched.has('harness')) commands.push(['npm', 'run', 'test:agents']);
    const suites = active.map(key => rules[key]).filter(rule => rule.tests);
    const tests = suites.flatMap(rule => rule.tests.map(id => `server/${id}.test.mjs`));
    if (tests.length) commands.push(['node', '--test', ...tests]);
    for (const rule of suites) if (rule.python) commands.push(python(rule.python));
    if (touched.has('ai')) commands.push(python('test_agent_tools.py'));
  }
  if (board) commands.push(['npm', 'run', 'test:board']);
  for (const spec of specs) commands.push(['node', 'node_modules/@playwright/test/cli.js', 'test', `e2e/${spec}.spec.ts`]);
  return { level, modules, context, commands };
}
