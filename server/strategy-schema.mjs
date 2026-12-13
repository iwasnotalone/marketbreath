import {z} from 'zod';
import {mainBoardPattern} from './stock-scope.mjs';
export const priceFields={
  buyPrice:z.number().positive().max(1000000),sellPrice:z.number().positive().max(1000000),
  stopLoss:z.number().positive().max(1000000),maxHoldingDays:z.number().int().min(1).max(252),
};
export const validPrices=v=>v.stopLoss<v.buyPrice&&v.buyPrice<v.sellPrice;
export const entryFields={jBuy:z.number().min(-100).max(200).default(0),jSell:z.number().min(-100).max(200).default(100),entryMode:z.enum(['fixed','ma','kdj']).default('fixed'),buyPrice:priceFields.buyPrice.nullable().optional(),maPeriod:z.number().int().min(2).max(250).nullable().optional()};
export const validEntry=v=>v.entryMode==='kdj'?v.jBuy<v.jSell:typeof v.sellPrice==='number'&&v.stopLoss<v.sellPrice&&(v.entryMode==='ma'?Number.isInteger(v.maPeriod)&&v.maPeriod>=2&&v.maPeriod<=250:typeof v.buyPrice==='number'&&validPrices(v));
export const strategySchema=z.object({
  title:z.string().trim().min(1).max(100),symbol:z.string().regex(mainBoardPattern,'策略回测目前仅支持沪深主板股票'),
  ...entryFields,sellPrice:priceFields.sellPrice.nullable().optional(),stopLoss:priceFields.stopLoss,rationale:z.string().trim().max(10000).default(''),
  sourceJobId:z.string().uuid().optional(),
}).refine(validEntry,'KDJ 买入 J 阈值必须小于卖出 J 阈值；固定买入需满足止损价 < 买入价 < 卖出价；均线买入需选择 2—250 日周期，且止损价 < 卖出价');
export const draftSchema=z.object({title:z.string().max(100),symbol:z.string().regex(/^\d{6}$/).nullable(),
  ...entryFields,buyPrice:priceFields.buyPrice.nullable(),sellPrice:priceFields.sellPrice.nullable(),stopLoss:priceFields.stopLoss.nullable(),
  rationale:z.string().max(10000)});
