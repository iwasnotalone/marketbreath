import test from 'node:test';
import assert from 'node:assert/strict';
import {NestFactory} from '@nestjs/core';

const body={description:'策略',modelProvider:'deepseek'};

test('concurrent first requests share one lazy standalone Nest service',async t=>{
  const create=t.mock.method(NestFactory,'createApplicationContext');
  const {getDraftService}=await import('../draft.service.ts');
  assert.equal(create.mock.callCount(),0);
  const [a,b]=await Promise.all([getDraftService(),getDraftService()]);
  assert.equal(a,b);
  assert.equal(create.mock.callCount(),1);
  assert.equal(create.mock.calls[0].arguments[1].abortOnError,false);
  const generate=t.mock.fn(async()=>'not JSON');
  const result=await a.execute({body,generate,signal:new AbortController().signal});
  assert.equal(generate.mock.callCount(),1);
  assert.ok(result.guidance);
  assert.ok(!('workflow' in result) && !('model' in result));
  await assert.rejects(b.execute({body,generate,signal:AbortSignal.abort()}));
  assert.equal(generate.mock.callCount(),1);
});
