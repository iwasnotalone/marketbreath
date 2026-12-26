import test from 'node:test';
import assert from 'node:assert/strict';
import {annualReturns,tradePerformance} from '../../../../src/ai-performance.ts';
const fill=(date,side,price,quantity,commission=0)=>({date,side,price,quantity,commission});
test('trade returns include both fees, dividends and partial fills; open trades do not affect win rate',()=>{
  const r=tradePerformance([fill('2023-01-01','buy',10,100,1),fill('2023-01-02','buy',10,100,1),fill('2023-01-05','sell',9,100,1),fill('2023-01-06','sell',9,100,1),fill('2023-02-01','buy',10,100,1)], [{date:'2023-01-05',cashPerShare:2,shareMultiplier:1}],12);
  assert.equal(r.closed,1);assert.equal(r.wins,1);assert.equal(r.winRate,100);assert.equal(r.trades[0].netProfit,196);assert.equal(r.trades[0].returnPct,196/2002*100);assert.equal(r.trades[1].netProfit,199);
});
test('split entitlement precedes ex-date fills and preserves cost basis',()=>{
  const r=tradePerformance([fill('2023-01-01','buy',10,100),fill('2023-01-02','sell',5,200),fill('2023-01-02','buy',5,100)], [{date:'2023-01-02',cashPerShare:1,shareMultiplier:2}],5);
  assert.equal(r.trades[0].netProfit,100);assert.equal(r.trades[1].dividends,0);assert.equal(r.trades[1].netProfit,0);
});
test('win rate handles losses, breakeven and empty samples',()=>{
  assert.equal(tradePerformance([],[],1).winRate,null);
  const r=tradePerformance([fill('2023-01-01','buy',10,100),fill('2023-01-02','sell',10,100),fill('2023-01-03','buy',10,100),fill('2023-01-04','sell',9,100)],[],9);
  assert.equal(r.winRate,0);assert.equal(r.flat,1);assert.equal(r.losses,1);
  assert.throws(()=>tradePerformance([fill('2023-01-01','sell',10,100)],[],10));
});
test('yearly returns chain prior year equity including incomplete years and open positions',()=>{
  const r=annualReturns([{date:'2023-07-01',equity:110},{date:'2023-12-29',equity:120},{date:'2024-01-02',equity:115},{date:'2024-08-01',equity:90}],100);
  assert.equal(r[0].startEquity,100);assert.equal(r[1].startEquity,120);assert.equal(r[1].returnPct,-25);assert.equal(r[0].first,'2023-07-01');assert.ok(Math.abs(r.reduce((p,y)=>p*(1+y.returnPct/100),1)-.9)<1e-12);
});
