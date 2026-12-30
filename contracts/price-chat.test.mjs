import test from 'node:test';
import assert from 'node:assert/strict';
import {pricePlan} from '../src/pricePlan.ts';
import {compileStrategy} from '../server/modules/strategy/ai-strategy-compiler.ts';
test('absolute prices are not percentages or a placeholder security',()=>{
 const text='最近三个月走势   180买入   220卖出  170止损';
 const plan=pricePlan(text);assert.equal(plan.symbol,'');assert.equal(plan.months,3);
 const {months,...input}=pricePlan(text,'600000');assert.equal(months,3);const {spec}=compileStrategy(input);
 assert.equal(spec.stopLossPct,null);assert.equal(spec.exit.match,'any');
 assert.deepEqual([...spec.entry.conditions,...spec.exit.conditions].map(c=>[c.op,c.right.value]),[['lte',180],['gt',170],['gte',220],['lte',170]]);
 assert.equal(pricePlan('不要180买入220卖出170止损'),null);
 assert.equal(pricePlan('180买入220卖出170%止损'),null);
 assert.equal(pricePlan('600000 180.5元买入，220卖出，170止损').symbol,'600000');
});
