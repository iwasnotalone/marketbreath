import { Inject, Injectable } from '@nestjs/common';
import type { Database, RecallItem, RecallSnapshot, RecallTask } from './memory.types.ts';
import { RecallRepository } from './recall.repository.ts';

const aliases: RegExp[] = [
  /成交量|放量|缩量|量能|量价/, /走势|趋势|行情|技术面|均线/, /估值|市盈率|市净率/,
  /财报|业绩|盈利|基本面/, /回撤|风险|止损/,
];
const horizon = /短线|短期|长线|长期|中线|波段/;
const style = /简短|简洁|简明|详细|详尽/;
const styleShort = /简短|简洁|简明/;
const styleLong = /详细|详尽/;
const horizonShort = /短线|短期/;
const horizonLong = /长线|长期|中线|波段/;
const negated = /(?:不看|不要|别|无需|不用|避免|不想|不想要)(短线|波段|长线|中线|长期|短期|简短|简洁|详细|详尽|简明)/g;
const research = /分析|研究|复盘|看看|股票|个股|交易|选股|投资|持有|买入|卖出|仓位|策略/;

const codes = (text: string): string[] =>
  text.match(/(?<![0-9a-z])(?:sh|sz|bj)?(?:00[0123]|30[01]|60[0135]|688|920)[0-9]{3}(?![0-9a-z])/gi)?.map(value => value.slice(-6)) ?? [];

// Current-turn intent directions, with negated mentions (不看短线) removed.
function directions(text: string): Set<string> {
  const out = new Set<string>();
  for (const [re, name] of [[styleLong, 'detail'], [styleShort, 'brief'], [horizonLong, 'long'], [horizonShort, 'short']] as [RegExp, string][]) {
    if (re.test(text)) out.add(name);
  }
  for (const m of text.matchAll(negated)) {
    const word = m[1];
    if (styleLong.test(word)) out.delete('detail');
    else if (styleShort.test(word)) out.delete('brief');
    else if (horizonLong.test(word)) out.delete('long');
    else out.delete('short');
  }
  return out;
}

// Only fixed labels and stock identifiers leave the extractor. Never copy a clause.
function extract(question: string): Map<string, string> {
  const slots = new Map<string, string>();
  for (const part of question.split(/[，,。；;！!、\n]/)) {
    const clause = part.trim();
    const term = clause.match(/^(?:请记住[：:]?\s*)?我(?:更)?(?:偏好|喜欢|倾向于)(短线|波段|长线|中线|长期|短期)(?:交易|投资|操作)?$/);
    if (term) slots.set('horizon', '研究周期偏好：' + term[1]);
    const format = clause.match(/^(?:以后)?(?:请|我偏好|我喜欢)(简短|简洁|详细|简明)(?:地)?(?:回答|回复|分析)$/);
    if (format) slots.set('style', '回答偏好：' + format[1]);
    if (/@|编号|客户|密码|验证码|手机|电话|账号|账户|身份证|密钥|口令|银行卡|token|secret|password/i.test(clause)) continue;
    const topics = aliases.map(re => clause.match(re)?.[0]).filter(Boolean) as string[];
    if (!topics.length && !research.test(clause)) continue;
    for (const code of codes(clause).slice(0, 2)) {
      const [before, after] = clause.split(code);
      if (!/(?:^|分析|复盘|看看|研究|股票|个股|代码|关注)(?:一下)?[：:\s]*(?:sh|sz|bj)?$/i.test(before)) continue;
      if (!/^(?:$|\s|的|走势|股价|趋势|风险|业绩|财报|如何|怎么样|[？?]|成交量|量能|估值|分析|复盘|基本面|技术面)/.test(after)) continue;
      if (slots.size < 6) slots.set('stock:' + code, '曾研究：' + [code, ...topics].join(' '));
    }
  }
  return slots;
}

export class RecallService {
  private readonly repository: RecallRepository;
  constructor(repository: RecallRepository) { this.repository = repository; }

  snapshot(owner: string): Promise<RecallSnapshot> { return this.repository.snapshot(owner); }

  change(owner: string, enabled: boolean | null, id: string | null, text: string, put: boolean): Promise<RecallSnapshot> {
    return this.repository.change(owner, enabled, id, text, put);
  }

  async recall(task: RecallTask, manual: string): Promise<string[]> {
    const { enabled, items } = await this.repository.snapshot(task.owner_id);
    if (!enabled) return [];
    const question = String(task.input.question);
    const query = question + ' ' + (task.input.symbol ?? '');
    const symbols = codes(query);
    const current = extract(question);
    const score = (item: RecallItem): number => {
      const text = item.text;
      const matches = aliases.filter(re => re.test(text) && re.test(query)).length;
      if (item.kind === 'preference') {
        const dirs = directions(query);
        if (style.test(text)) {
          const brief = styleShort.test(text);
          const opposite = brief ? dirs.has('detail') : dirs.has('brief');
          if (style.test(manual) || current.has('style') || opposite) return 0;
          return 6;
        }
        if (horizon.test(text)) {
          const brief = horizonShort.test(text);
          const long = horizonLong.test(text);
          const opposite = brief ? dirs.has('long') : long ? dirs.has('short') : false;
          if (horizon.test(manual) || current.has('horizon') || opposite) return 0;
        }
        return symbols.length || research.test(query) || horizon.test(query) || aliases.some(re => re.test(query)) ? 5 : 0;
      }
      if (symbols.length) return symbols.some(code => text.includes(code)) ? 4 + matches : 0;
      return matches;
    };
    const ranked = items.map(item => ({ text: item.text, score: score(item) })).filter(row => row.score > 0).sort((a, b) => b.score - a.score);
    const result: string[] = [];
    for (const { text } of ranked) {
      if (JSON.stringify([...result, text]).length <= 480) result.push(text);
      if (result.length === 5) break;
    }
    return result;
  }
}

export async function remember(client: Database, task: RecallTask): Promise<void> {
  const slots = extract(String(task.input.question));
  if (!slots.size) return;
  await new RecallRepository(client).remember(task, slots);
}
Inject(RecallRepository)(RecallService, undefined, 0);
Injectable()(RecallService);
