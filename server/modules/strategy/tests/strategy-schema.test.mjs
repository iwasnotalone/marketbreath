import {test} from 'node:test';
import assert from 'node:assert/strict';
import {strategySchema} from '../strategy-schema.ts';
import {backtestSchema} from '../../../platform/schemas.mjs';
const strategy={title:'test',symbol:'000001',buyPrice:10,sellPrice:12,stopLoss:9,maxHoldingDays:5,allocationPct:20};
test('KDJ defaults to 0/100, permits null prices and validates thresholds',()=>{
  const input={...strategy,entryMode:'kdj',buyPrice:null,sellPrice:null};
  const parsed=strategySchema.parse(input);assert.equal(parsed.jBuy,0);assert.equal(parsed.jSell,100);
  for(const change of [{jBuy:100,jSell:0},{jBuy:-101},{jSell:201},{stopLoss:0}])assert.equal(strategySchema.safeParse({...input,...change}).success,false);
  assert.ok(backtestSchema.safeParse({...input,strategyType:'winrate',start:'2026-01-01',end:'2026-02-01'}).success);
});
test('price strategy rejects inverted levels and unsupported symbols',()=>{
  assert.ok(strategySchema.safeParse(strategy).success);
  for(const change of [{sellPrice:9},{stopLoss:11},{symbol:'300308'},{buyPrice:NaN}])assert.equal(strategySchema.safeParse({...strategy,...change}).success,false);
});
test('winrate requests need only prices, symbol and dates; money and costs are ignored',()=>{
  const input={strategyType:'winrate',symbol:'000001',start:'2026-01-01',end:'2026-02-01',buyPrice:10,sellPrice:12,stopLoss:9,capital:1,commissionBps:99};
  const parsed=backtestSchema.parse(input);assert.equal(parsed.capital,undefined);assert.equal(parsed.commissionBps,undefined);
  assert.equal(backtestSchema.safeParse({...input,sellPrice:8}).success,false);
});
test('MA entry validates period and does not require a fixed buy price',()=>{
  const value={...strategy,entryMode:'ma',maPeriod:250,buyPrice:null};
  assert.ok(strategySchema.safeParse(value).success);
  for(const period of [null,1,251,20.5])assert.equal(strategySchema.safeParse({...value,maPeriod:period}).success,false);
  assert.ok(backtestSchema.safeParse({...value,strategyType:'winrate',start:'2026-01-01',end:'2026-02-01'}).success);
});
test('backtest preserves price parameters and requires a complete price strategy',()=>{
  const body={...strategy,strategyType:'price',capital:100000,start:'2026-01-01',end:'2026-06-01',commissionBps:3,stampTaxBps:5,slippageBps:5};
  const result=backtestSchema.parse(body);assert.equal(result.buyPrice,10);assert.equal(result.maxHoldingDays,5);assert.equal(result.strategyType,'price');
  assert.equal(backtestSchema.safeParse({...body,buyPrice:undefined}).success,false);
  assert.equal(backtestSchema.safeParse({...body,start:body.end}).success,false);
});
