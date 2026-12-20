import 'dotenv/config';
export const enabled = process.env.AGENT_STACK === 'postgres';
export const queues = {index:'knowledge.index',analysis:'agent.analysis',backtest:'quant.backtest'};
export const retrievalMethod = 'keyword';
export const rerankMethod = process.env.RERANK_METHOD || 'keyword';
export const tokenizerVersion = 'intl-zh-word-v1';
export const chunkVersion = 'paragraph-800-v1';
export const terminal = status => ['completed','failed','cancelled','needs_review'].includes(status);
export class AppError extends Error {
  constructor(message, status=400, code='INVALID_REQUEST') { super(message); this.status=status; this.code=code; }
}
export const assert = (condition,message,status=400) => { if (!condition) throw new AppError(message,status); };
