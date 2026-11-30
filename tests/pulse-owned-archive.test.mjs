import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveOwnedPulsePair} from '../dashboard/pulse-owned-archive.mjs';
function fixture({missing=false,offline=false,reserved=true,duplicate=false}={}){
 const calls=[],records=[];
 return {calls,records,deps:{
  list:()=>[{session_id:'one',label:'WhatsApp principal'},{session_id:'two',label:'Consecom'},{session_id:'other',label:'iphone'},...(duplicate?[{session_id:'extra',label:'Consecom'}]:[])],
  check:async id=>({ok:true,connected:!offline,sessionId:id,number:id==='one'?'5511999990001':'5511999990002'}),
  request:async (path,opts)=>{calls.push({path,opts});return opts?{success:true}:{status:true,data:missing?[]:[{id:'existing'}]};},
  reserve:()=>reserved,record:r=>records.push(r)
 }};
}
test('archives only two owned existing conversations and sends nothing',async()=>{
 const f=fixture();const r=await archiveOwnedPulsePair(f.deps);
 assert.equal(r.state,'GATEWAY_ACCEPTED');
 assert.deepEqual(f.calls.filter(c=>c.opts),[
  {path:'/api/chat/one/5511999990002%40s.whatsapp.net/archive',opts:{method:'PUT',data:{archive:true}}},
  {path:'/api/chat/two/5511999990001%40s.whatsapp.net/archive',opts:{method:'PUT',data:{archive:true}}}
 ]);
 assert.equal(f.records.length,1);
});
for(const [options,state] of [[{missing:true},'NO_EXISTING_CHAT_ON_BOTH_SIDES'],[{offline:true},'PAIR_NOT_CONNECTED'],[{reserved:false},'ALREADY_ATTEMPTED'],[{duplicate:true},'PAIR_NOT_UNIQUE']]){
 test('no write for '+state,async()=>{const f=fixture(options);assert.equal((await archiveOwnedPulsePair(f.deps)).state,state);assert.equal(f.calls.filter(c=>c.opts).length,0);});
}
