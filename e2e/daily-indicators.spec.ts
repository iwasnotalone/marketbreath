import {expect,test} from '@playwright/test';
import {dailyChangeLabel,dailyIndicators} from '../src/components/daily-indicators';

test('日 K 涨跌幅对比昨收，缺少昨收不显示虚假零值',()=>{
  expect(dailyChangeLabel(10)).toBe('—');
  expect(dailyChangeLabel(10,10)).toBe('0.00%');
  expect(dailyChangeLabel(10.35,10)).toBe('+3.50%');
  expect(dailyChangeLabel(7.99,8)).toBe('-0.13%');
});

test('均线和布林带只取当日及之前的完整窗口',()=>{
  const rows=dailyIndicators(Array.from({length:61},(_,i)=>i+1));
  expect(rows[8].ma10).toBeNull();
  expect(rows[9].ma10).toBe(5.5);
  expect(rows[18].upper).toBeNull();
  expect(rows[19].ma20).toBe(10.5);
  expect(rows[19].upper).toBeCloseTo(10.5+Math.sqrt(133),10);
  expect(rows[19].lower).toBeCloseTo(10.5-Math.sqrt(133),10);
  expect(rows[58].ma60).toBeNull();
  expect(rows[59].ma60).toBe(30.5);
  expect(rows[60]).toMatchObject({ma10:56.5,ma20:51.5,ma60:31.5});
  expect(dailyIndicators(Array(20).fill(8))[19]).toMatchObject({upper:8,lower:8,ma20:8});
});
