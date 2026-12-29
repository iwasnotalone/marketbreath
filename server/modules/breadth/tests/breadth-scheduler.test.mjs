import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectionDate} from '../../../../scripts/breadth-scheduler.mjs';
test('daily breadth waits for Shanghai close and skips weekends',()=>{
  assert.equal(collectionDate(new Date('2026-12-11T07:39:00Z')),null);
  assert.equal(collectionDate(new Date('2026-12-11T07:40:00Z')),'2026-12-11');
  assert.equal(collectionDate(new Date('2026-12-11T16:00:00Z')),null);
  assert.equal(collectionDate(new Date('2026-12-13T09:00:00Z')),null);
  assert.equal(collectionDate(new Date('2026-12-14T08:00:00Z')),'2026-12-14');
});
