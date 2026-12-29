import { selectRecords } from './data.ts';
import type { IntradayResponse } from './intraday.ts';
import type { Period } from './breadth.repository.ts';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { BreadthRepository } from './breadth.repository.ts';

function failure(status: number, error: string) { return new HttpException({ error }, status); }
function validDate(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
    && Number.isFinite(Date.parse(value)));
}

export class BreadthService {
  private readonly repository: BreadthRepository;
  constructor(repository: BreadthRepository) { this.repository = repository; }

  health() { return { status: 'ok' }; }
  intraday(response: unknown) { return this.repository.intraday(undefined, response as IntradayResponse); }

  async index() {
    try {
      const payload = await this.repository.index();
      if (!payload.records.length || payload.metadata?.provider !== 'akshare') {
        throw failure(503, '中证全指行情尚未采集');
      }
      return payload;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw failure(500, '中证全指行情读取失败');
    }
  }

  async period(period: Period) {
    try {
      const payload = await this.repository.period(period);
      if (payload.records.length && payload.metadata?.provider !== 'akshare') {
        throw failure(503, '非 AKShare 数据已禁用，请重新采集');
      }
      return payload;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw failure(500, '每日涨跌统计读取失败，未使用测试数据替代');
    }
  }

  async backfill() {
    try { return await this.repository.backfill(); }
    catch { throw failure(500, '无法读取回补进度'); }
  }

  async breadth(query: Record<string, unknown>) {
    const { from, to } = query;
    const days = query.days ?? '30';
    const interval = query.interval ?? 'snapshot';
    const year = query.year ?? new Intl.DateTimeFormat('en', { timeZone:'Asia/Shanghai', year:'numeric' }).format(new Date());
    if (typeof days !== 'string' || !['7','30','90','all'].includes(days)) throw failure(400, '无效的记录范围');
    if (typeof interval !== 'string' || !['snapshot','daily','30','60'].includes(interval)
      || typeof year !== 'string' || !/^20[0-9]{2}$/.test(year)) throw failure(400, '无效的粒度或年份');
    if (!validDate(from) || !validDate(to)) throw failure(400, '无效的日期范围');
    if (from && to && from > to) throw failure(400, '开始日期不能晚于结束日期');
    try {
      const payload = await this.repository.records(interval, year);
      const filtered = payload.records.filter(row => (!from || row.date >= from) && (!to || row.date <= to));
      if(interval !== 'snapshot') {
        const meta=payload.metadata;
        if (meta && meta.requestedStocks < meta.universeSize) throw failure(503, '历史统计只有测试样本，完整性校验未通过，已禁止展示');
        return {
          records:selectRecords(filtered,days),totalRecords:payload.records.length,filteredRecords:filtered.length,
          source:meta?.source || 'AKShare / 新浪历史行情汇总',sourceUrl:meta?.sourceUrl || 'https://akshare.akfamily.xyz/data/stock/stock.html',
          methodology:meta?.methodology || '历史数据尚未采集。',historyNote:meta?.historyNote || '请先完成历史回补任务。',
          interval,year,coverage:meta ? {
            status:meta.status,universeSize:meta.universeSize,requestedStocks:meta.requestedStocks,successfulStocks:meta.successfulStocks,
            failedStocks:meta.failedStocks.length,emptyStocks:meta.emptyStocks.length,firstTime:meta.firstTime,lastTime:meta.lastTime,
            requestedStart:meta.requestedStart,requestedEnd:meta.requestedEnd,collectedAt:meta.collectedAt
          }:null
        };
      }
      return {
        records:selectRecords(filtered, days), totalRecords:payload.records.length,interval,
        source:'AKShare stock_market_activity_legu / 乐咕乐股',
        sourceUrl:'https://legulegu.com/stockdata/market-activity',
        methodology:'沿用上游全市场上涨、下跌、平盘、停牌分类；交易家数=上涨+下跌+平盘，不含停牌。上游未在此接口明确交易所、ST、新股筛选细则。',
        historyNote:'接口仅返回最新统计；本应用保存每日采集快照。同一天更新一条记录，未采集日期不会补零或生成模拟数据。盘中采集值可能尚未收盘。'
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      console.error(error);
      throw failure(500, '数据文件读取失败，请检查采集日志与文件格式');
    }
  }
}
Inject(BreadthRepository)(BreadthService, undefined, 0);
Injectable()(BreadthService);
