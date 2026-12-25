import path from 'node:path';
import { readBreadth } from '../../data.mjs';
import { Injectable } from '@nestjs/common';
import { createIntradayHandler } from '../../intraday.mjs';

const defaultDir = path.resolve(import.meta.dirname, '../../../data');
export type Period = 'year' | 'month';
interface Payload {
  records: { date: string }[];
  metadata?: {
    provider?: string; source?: string; sourceUrl?: string; methodology?: string; historyNote?: string;
    status: string; universeSize: number; requestedStocks: number; successfulStocks: number;
    failedStocks: unknown[]; emptyStocks: unknown[]; firstTime: string; lastTime: string;
    requestedStart: string; requestedEnd: string; collectedAt: string;
  };
}

export class BreadthRepository {
  private read(filename: string): Promise<unknown> {
    return readBreadth(path.join(process.env.DATA_DIR || defaultDir, filename));
  }

  index() { return this.read('csi-all-share.json') as Promise<Payload>; }
  period(period: Period) { return this.read(`breadth-${period}.json`) as Promise<Payload>; }
  backfill() { return this.read('backfill-status.json'); }
  records(interval: string, year: string) {
    const filename = interval === 'snapshot' ? 'breadth.json' : `history-${year}-${interval}.json`;
    return this.read(filename) as Promise<Payload>;
  }

  readonly intraday = createIntradayHandler();
}
Injectable()(BreadthRepository);
