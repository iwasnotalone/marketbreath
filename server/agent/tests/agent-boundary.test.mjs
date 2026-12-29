import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {parse} from 'acorn';

// Every path below is relative to the server/ directory.
const root = new URL('../../', import.meta.url);
const url = file => new URL(file, root);

// Compatibility shims were removed: no .mjs forwarding shell may survive.
const removedShims = [
  'research-agent.mjs','research-graph.mjs','strategy-graph.mjs',
  'agent-model.mjs','agent-middleware.mjs','agent-tools.mjs','agent-node.mjs',
];
for (const shim of removedShims) {
  test(`${shim} compatibility shim is gone`, () => {
    assert.ok(!existsSync(url(shim)), `${shim} still exists`);
  });
}

function statements(file) {
  const source = readFileSync(url(file),'utf8');
  return parse(file.endsWith('.ts') ? stripTypeScriptTypes(source) : source,
    {ecmaVersion:'latest', sourceType:'module'}).body;
}

// Inspect executable imports, not comments, strings or type-only references.
function dependencies(file) {
  const edges = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    const dynamic = node.type === 'ImportExpression';
    if (dynamic || ['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type)) {
      const spec = node.source?.value;
      if (spec?.startsWith('.')) {
        const target = new URL(spec, url(file)).href;
        const names = node.specifiers?.map(s => s.imported?.name) ?? [];
        edges.push({target, dynamic, names});
      }
    }
    Object.values(node).forEach(visit);
  }
  visit(statements(file));
  return edges;
}

const wiring = [
  ['platform/pipeline.mjs','agent/research-agent.ts','runAgent'],
  ['platform/models.mjs','agent/models/adapter.ts','agentTurn'],
  ['modules/strategy/draft.service.ts','agent/graphs/strategy.ts','runStrategyDraft'],
  ['agent/research-agent.ts','agent/middleware/tools.ts','createToolMiddleware'],
  ['agent/research-agent.ts','agent/graphs/research.ts'],
  ['agent/middleware/tools.ts','agent/tools/research.ts','runResearchTool'],
  ['agent/middleware/tools.ts','agent/models/adapter.ts','toolOutput'],
  ['agent/middleware/tools.ts','agent/nodes/tools.ts'],
  ['agent/nodes/tools.ts','agent/tools/research.ts','createResearchTools'],
  ['agent/middleware/tools.ts','agent/state/limits.ts','MAX_CALLS'],
  ['platform/graph-state.mjs','agent/state/limits.ts','MAX_ROUNDS'],
];
for (const [file,target,name] of wiring) {
  test(`${file} imports ${name ?? 'lazily'} from ${target}`, () => {
    const edges = dependencies(file).filter(edge => edge.target === url(target).href);
    if (name) assert.ok(edges.some(edge => edge.names.includes(name)));
    else assert.deepEqual(edges.map(edge => edge.dynamic), [true]);
  });
}

test('production modules never import the deleted shims', () => {
  const forbidden = new Set(removedShims.map(file => url(file).href));
  for (const file of new Set(wiring.flatMap(([from,to]) => [from,to]))) {
    for (const {target} of dependencies(file)) assert.ok(!forbidden.has(target), `${file} -> ${target}`);
  }
});
