import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseApproachInterval,distributedIntervalMs,distributedDueAt} from '../dashboard/approach-cadence.mjs';
test('all possible choices are between 90 and 180 seconds and at least 5 seconds apart',()=>{
 for(let previous=90000;previous<=180000;previous+=1000){
  let count;
  chooseApproachInterval(previous,n=>{count=n;return 0;});
  const values=Array.from({length:count},(_,i)=>chooseApproachInterval(previous,()=>i));
  assert.equal(new Set(values).size,count);
  for(const value of values){assert.ok(value>=90000&&value<=180000);assert.ok(Math.abs(value-previous)>=5000);}
 }
});
test('repeated random selections keep the bounds and difference',()=>{
 let previous=0;
 const values=new Set();
 for(let i=0;i<1000;i++){
  const next=chooseApproachInterval(previous);values.add(next);
  assert.ok(next>=90000&&next<=180000);
  assert.ok(Math.abs(next-previous)>=5000);
  previous=next;
 }
 assert.ok(values.size>1);
});

test('distributed 100 approaches have 348s interval; no catch-up burst after outage',()=>{
 const gap=distributedIntervalMs(480,1060,100);
 assert.equal(gap,348000);
 assert.equal(distributedIntervalMs(480,1020,100),324000);
 const last=Date.parse('2026-12-01T14:00:00Z');
 assert.equal(distributedDueAt({last_attempt_ms:last,last_finished_ms:last+1000},gap),last+349000);
 assert.equal(distributedDueAt({last_attempt_ms:last+3600000,last_finished_ms:last+3600000},gap),last+3948000);
});
