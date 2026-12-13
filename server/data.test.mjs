import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readBreadth, selectRecords} from './data.mjs';
test('missing file is empty; corrupted file is not silently treated as empty',async()=>{
  const folder=await mkdtemp(path.join(tmpdir(),'breadth-'));
  try {
    const file=path.join(folder,'data.json');
    assert.deepEqual((await readBreadth(file)).records,[]);
    await writeFile(file,'broken');
    await assert.rejects(readBreadth(file));
  } finally {await rm(folder,{recursive:true,force:true});}
});
test('range selects actual records without fabricating missing dates',()=>{
  const records=Array.from({length:12},(_,i)=>({date:String(i)}));
  assert.equal(selectRecords(records,'7').length,7);
  assert.equal(selectRecords(records,'7')[0].date,'5');
  assert.equal(selectRecords(records,'all').length,12);
  assert.throws(()=>selectRecords(records,'bad'));
});
