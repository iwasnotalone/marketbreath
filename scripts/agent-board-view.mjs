// Embedded in a standalone file, with no imports or network dependencies.
function mount({ generatedAt, summary, warnings, tasks }) {
  const $ = selector => document.querySelector(selector);
  function el(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  const date = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未知';
  const count = n => n + ' / ' + summary.total + ' 项';
  const duration = ms => ms == null ? '未知' : ms < 60000 ? Math.round(ms / 1000) + ' 秒'
    : ms < 3600000 ? Math.floor(ms / 60000) + ' 分' : (ms / 3600000).toFixed(1) + ' 小时';
  $('time').textContent = '离线快照 · ' + date(generatedAt);
  for (const message of warnings) $('#warnings').append(el('p', message));
  const done = summary.byStatus.DONE || 0;
  const metrics = [
    ['完成率', summary.total ? Math.round(done * 100 / summary.total) + '%' : '—', count(done)],
    ['重试次数', summary.retries, '累计重新领取'],
    ['平均评分', summary.averageScore?.toFixed(1) ?? '未评分', count(summary.rated)],
    ['Token 用量', summary.tokens.total?.toLocaleString() ?? '未知', count(summary.tokens.recorded)],
    ['费用 · USD', summary.costUsd.total ?? '未知', count(summary.costUsd.recorded)],
  ];
  for (const [label, value, caption] of metrics) {
    const stat = el('div', label);
    stat.append(el('strong', value), el('small', caption));
    $('#metrics').append(stat);
  }
  const labels = { PLANNED:'已计划', READY:'就绪', RUNNING:'执行中', REVIEW:'审查中',
    VERIFYING:'验收中', BLOCKED:'阻塞', FAILED:'失败', DONE:'完成' };
  const phase = s => labels[s] ?? s;
  const badge = s => el('span', phase(s), 'badge ' + s);
  for (const state of Object.keys(summary.byStatus))
    $('#state').add(new Option(phase(state) + ' · ' + summary.byStatus[state], state));
  for (const role of new Set(tasks.map(t => t.role))) $('#role').add(new Option(role, role));

  function inspect(t) {
    const body = $('article');
    body.replaceChildren(badge(t.status), el('code', t.id), el('h2', t.title), el('p', t.objective));
    function field(label, value) {
      if (value == null || value === '') return;
      const row = el('div', '', 'field');
      row.append(el('small', label), el('span', value));
      body.append(row);
    }
    field('负责人', [t.role, t.developer].filter(Boolean).join(' · '));
    field('分支', t.branch);
    field('提交', t.head);
    field('交接说明', t.handoff);
    field('已集成', t.integratedHead);
    field('前置任务', t.dependencies?.join(' · '));
    field('写入范围', t.writeScope?.join('\n'));
    field('验收条件', t.acceptance?.join('\n'));
    field('阻塞原因', t.blockedReason);
    field('失败原因', t.lastError);
    for (const [label, gate] of [['审查', t.review], ['QA', t.qa]]) {
      if (gate) field(label, [gate.agent, gate.verdict, gate.note].filter(Boolean).join(' · '));
    }
    if (t.verification) {
      field('自动验证', t.verification.passed ? '通过' : '未通过');
      for (const result of t.verification.results ?? [])
        field('退出码 ' + result.exitCode, result.command);
    }
    field('领取次数', t.attempts ?? 0);
    field('首次领取至完成', duration(t.elapsedMs));
    field('Token', t.tokens ?? '未知');
    field('费用 USD', t.costUsd ?? '未知');
    body.append(el('h3', '评分反馈'));
    if (!t.ratings.length) body.append(el('p', '暂无评分'));
    for (const r of t.ratings.toReversed()) {
      body.append(el('small', date(r.at)), el('p', '★ ' + r.score + ' / 5　' + r.feedback));
    }
    body.append(el('h3', '任务时间线'));
    if (!t.events.length) body.append(el('p', '暂无事件'));
    for (const e of t.events.toReversed()) {
      const line = el('section', [e.type, phase(e.status)].filter(Boolean).join(' · '));
      line.append(el('small', date(e.at)));
      if (e.note) line.append(el('p', e.note));
      body.append(line);
    }
    $('dialog').showModal();
    $('dialog').scrollTop = 0;
  }
  tasks.sort((a, b) => Number(a.status === 'DONE') - Number(b.status === 'DONE')
    || (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || b.id.localeCompare(a.id));
  function update() {
    const query = $('input').value.trim().toLowerCase();
    const list = $('#tasks');
    list.replaceChildren();
    for (const t of tasks) {
      if ($('#state').value && t.status !== $('#state').value) continue;
      if ($('#role').value && t.role !== $('#role').value) continue;
      if (![t.title, t.id, t.developer, t.branch, t.objective].join(' ').toLowerCase().includes(query)) continue;
      const row = el('button', '', 'row');
      const title = el('b', t.title);
      title.append(el('small', t.branch || t.blockedReason || t.lastError || date(t.updatedAt)));
      row.append(el('code', t.id), title, el('span', t.developer || t.role), badge(t.status),
        el('span', duration(t.elapsedMs)), el('span', t.score ? '★ ' + t.score : '—'), el('i', '›'));
      row.onclick = () => inspect(t);
      list.append(row);
    }
    $('output').textContent = list.childElementCount + ' 项';
    if (!list.childElementCount) list.append(el('p', tasks.length ? '没有符合条件的任务' : '队列为空'));
  }
  $('nav').oninput = update;
  $('#close').onclick = () => $('dialog').close();
  update();
}

export function renderBoard(report) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>开发任务 · Market Breadth</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1220px;padding:36px 4%;background:#f5f7fa;color:#172b40;
font:14px/1.6 system-ui,"Microsoft Yahei",sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
header,nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{justify-content:space-between;margin-bottom:20px}h1,h2{margin:4px 0}
header b{letter-spacing:.2em;color:#12766c;font-size:12px}small,time,output,code{color:#627286;font-size:13px}
small{display:block;font-weight:400}#metrics{display:grid;grid-template-columns:repeat(5,1fr);
background:linear-gradient(110deg,#132537,#183e50);color:#b8d5da;padding:20px 12px;border-radius:15px}
#metrics div{padding:0 20px}#metrics small{color:inherit}strong{display:block;color:white;font-size:25px}
#metrics div:first-child strong{color:#62f0cb}
main,dialog{background:white;border:1px solid #dfe6ec;border-radius:14px;overflow:hidden}
main{margin-top:24px}nav{padding:18px}output{margin-right:auto}
input,select,button{font:inherit;color:inherit;border:1px solid #d9e1eb;border-radius:8px;background:white;padding:8px 12px}
input{width:250px}button,select{cursor:pointer}button:hover{background:#eef8f7}
.row{display:grid;width:100%;text-align:left;align-items:center;gap:14px;border:none;border-top:1px solid #edf0f4;
border-radius:0;grid-template-columns:86px 1fr 14% 82px 86px 46px 12px;padding:16px 20px}
div.row{color:#627286;background:#f8fafc;padding-block:9px;font-size:13px}
.badge{display:inline-block;width:fit-content;border-radius:20px;padding:3px 10px;background:#e7effe;color:#27579d;font-size:13px}
.DONE{background:#dff7ee;color:#086855}.BLOCKED,.FAILED,#warnings p{background:#ffece4;color:#a1411d}
.PLANNED,.READY{background:#edf1f6;color:#56687b}i{font:22px system-ui;color:#677887}
#tasks>p{text-align:center;padding:40px}dialog{color:inherit;overflow:auto;margin:auto 0 auto auto;height:100vh;
max-height:none;width:min(560px,100%);max-width:100%;border-radius:0;padding:0 24px 30px}
dialog::backdrop{background:#0e213955}#close{position:sticky;top:12px;float:right}
article{padding-top:22px}article code{margin-left:12px}article h3{margin-top:28px}
.field{display:grid;grid-template-columns:114px 1fr;border-bottom:1px solid #edf0f4;padding-block:9px;white-space:pre-wrap}
section{border-left:2px solid #61c9ae;padding:0 0 15px 16px}section p{margin:6px 0}
@media(max-width:850px){
body{padding:18px 3%}#metrics{grid-template-columns:repeat(3,1fr);gap:15px 4px}
#metrics div{padding:0 3px}strong{font-size:20px}nav{gap:8px;padding:12px}
input{width:100%}select{flex:1;min-width:0}div.row{display:none}
button.row{grid-template-columns:88px 1fr auto;padding:13px;gap:6px}
.row b{grid-row:1;grid-column:1/4}.row i,.row span:nth-child(5),.row span:nth-child(6){display:none}
}
</style>
<header><div><b>MARKET BREADTH</b><h1>开发任务看板</h1></div><time></time></header>
<div id="warnings"></div><div id="metrics"></div>
<main><nav><b>任务列表</b><output></output>
<input type="search" aria-label="搜索任务" placeholder="搜索编号、任务、人员或分支">
<select id="role" aria-label="角色"><option value="">全部角色</option></select>
<select id="state" aria-label="状态"><option value="">全部状态</option></select></nav>
<div class="row"><span>编号</span><span>任务 / 分支或更新时间</span><span>人员 / 角色</span><span>状态</span><span>完成耗时</span><span>评分</span></div>
<div id="tasks"></div></main>
<dialog aria-label="任务详情"><button id="close">关闭</button><article></article></dialog>
<script>(${mount})(JSON.parse(${JSON.stringify(JSON.stringify(report)).replaceAll('<', '\\u003c')}))</script></html>`;
}
