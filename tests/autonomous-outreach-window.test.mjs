import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auto-outreach-window-'));
process.env.PROSPECTOR_DATA_DIR=dir;
process.env.WA_AKG_SESSION_ID='test-session';
const d=await import('../dashboard/db.mjs');
const q=await import('../dashboard/prospecting-queue.mjs');
const {insideApproachWindow}=await import('../dashboard/outreach-window.mjs');
const {operatorSelected,conversationAuthorized}=await import('../dashboard/operator-outreach.mjs');
const at=new Date('2026-11-04T14:00:00Z'); // 11am Sao Paulo
d.setSetting('autonomous_outreach_enabled',true);
d.setSetting('paused',false);
function lead(name,phone){
 return d.addLead({business:name,phone,city:'Sorocaba',source:'MANUAL'}).lead;
}
function oldContact(l,when){
 d.run('INSERT INTO initial_contacts(lead_id,phone,status,job_id,created_at) VALUES(?,?,?,?,?)',
 l.id,l.phone,'SENT',d.id(),when);
 d.run("UPDATE leads SET stage='NO_INTEREST' WHERE id=?",l.id);
}
test('São Paulo window is inclusive at 08:00 and exclusive at 17:30',()=>{
 assert.equal(insideApproachWindow(new Date('2026-11-04T10:59:59Z')),false);
 assert.equal(insideApproachWindow(new Date('2026-11-04T11:00:00Z')),true);
 assert.equal(insideApproachWindow(new Date('2026-11-04T20:29:59Z')),true);
 assert.equal(insideApproachWindow(new Date('2026-11-04T20:30:00Z')),false);
 assert.equal(insideApproachWindow(new Date('2026-11-07T19:59:59Z')),true);
 assert.equal(insideApproachWindow(new Date('2026-11-07T20:00:00Z')),false);
 assert.equal(insideApproachWindow(new Date('2026-11-08T14:00:00Z')),false);
 d.setSetting('client_outreach_hours',{start:'08:00',end:'16:00'});
 assert.equal(insideApproachWindow(new Date('2026-11-04T19:00:00Z')),false);
 d.setSetting('client_outreach_hours',{start:'08:00',end:'17:30'});
});
test('automatic queue excludes recent approaches, duplicates, opt-outs, and queues due recontacts',()=>{
 const first=lead('Oficina Alfa','5515999890001');
 const sister=lead('OFICINA ÁLFA','5515999890002');
 const another=lead('Festas Ponto','5515999890003');
 const due=lead('Auto Centro Retorno','5515999890004');oldContact(due,'2026-08-04T12:00:00.000Z');
 const recent=lead('Auto Centro Recente','5515999890005');oldContact(recent,'2026-10-04T12:00:00.000Z');
 const refused=lead('Não Contatar','5515999890006');
 d.run('INSERT INTO suppressions(phone,reason,created_at) VALUES(?,?,?)',refused.phone,'opt_out',d.now());
 const before=q.enrollAutonomousApproaches({at:new Date('2026-11-04T10:59:59Z')});
 assert.equal(before.status,'OUTSIDE_WINDOW');
 const result=q.enrollAutonomousApproaches({at});
 assert.equal(result.status,'QUEUED');
 assert.equal(result.queued,3);
 const ids=d.all("SELECT lead_id FROM prospecting_batch_items WHERE batch_id=?",result.batchId).map(x=>x.lead_id);
 assert.equal(ids.includes(recent.id),false);
 assert.equal(ids.includes(refused.id),false);
 assert.equal(Number(ids.includes(first.id))+Number(ids.includes(sister.id)),1);
 assert.equal(ids.includes(another.id),true);
 assert.equal(ids.includes(due.id),true);
 assert.equal(q.approachQueueStatus().origin,'AUTONOMOUS');
 assert.equal(d.one('SELECT COUNT(*) n FROM leads WHERE contact_permission=1').n,0);
});
test('chosen interval is enforced even when the queue is checked every second',async()=>{
 let time=at.getTime();
 const sent=[];
 const send=async(_path,options)=>{sent.push({time,body:options.data.message.text});return {status:true};};
 const deps={currentTime:()=>time,getWaStatus:async()=>({connected:true,sessionId:'test-session'}),getSession:()=> 'test-session',send};
 assert.equal((await q.tickApproachQueue(deps)).status,'SENT');
 assert.equal(sent.length,1);
 const interval=q.approachQueueStatus().intervalSeconds*1000;
 time+=interval-1;
 assert.equal((await q.tickApproachQueue(deps)).status,'WAITING');
 assert.equal(sent.length,1);
 time+=1;
 assert.equal((await q.tickApproachQueue(deps)).status,'SENT');
 assert.equal(sent.length,2);
 assert.equal(sent[1].time-sent[0].time,interval);
 assert.ok(Math.abs(q.approachQueueStatus().intervalSeconds*1000-interval)>=5000);
 const contacted=d.one("SELECT lead_id FROM prospecting_batch_items WHERE status='SENT' ORDER BY attempt_at LIMIT 1").lead_id;
 assert.equal(operatorSelected(contacted),true);
 const thread=d.getThread(contacted);
 d.addMessage({threadId:thread.id,direction:'in',body:'Tudo bem, e com vocês?'});
 assert.equal(conversationAuthorized(contacted),true);
 const pendingBefore=d.one("SELECT COUNT(*) n FROM prospecting_batch_items WHERE status='QUEUED'").n;
 assert.ok(pendingBefore>0);
 time=Date.parse('2026-11-04T20:30:00Z'); // 17:30 São Paulo
 assert.equal((await q.tickApproachQueue(deps)).status,'OUTSIDE_WINDOW');
 assert.equal(sent.length,2);
 assert.equal(d.one("SELECT COUNT(*) n FROM prospecting_batch_items WHERE status='QUEUED'").n,pendingBefore);
 assert.equal(conversationAuthorized(contacted),true);
 d.setSetting('paused',true);
 assert.equal((await q.tickApproachQueue(deps)).status,'PAUSED');
});
test('uncertain autonomous send pauses subsequent recipients without retrying',async()=>{
 q.cancelApproachQueue();
 d.setSetting('paused',false);
 const fresh=lead('Oficina Segurança','5515999890099');
 const enrolled=q.enrollAutonomousApproaches({at});
 assert.equal(enrolled.status,'QUEUED');
 let calls=0;
 const time=Date.parse('2026-11-04T16:00:00Z');
 const first=await q.tickApproachQueue({
  currentTime:()=>time,getWaStatus:async()=>({connected:true,sessionId:'test-session'}),
  getSession:()=> 'test-session',
  send:async()=>{calls++;throw Error('synthetic uncertainty');}
 });
 assert.equal(first.status,'UNKNOWN');
 assert.equal(d.getSetting('paused'),true);
 assert.equal(calls,1);
 assert.equal((await q.tickApproachQueue({currentTime:()=>time+90_000})).status,'PAUSED');
 assert.equal(calls,1);
});
test.after(()=>{d.db.close();fs.rmSync(dir,{recursive:true,force:true});});


test('balanced production mode: lunch break, fixed cadence, verified pair and equal caps',async()=>{
 process.env.PROSPECTOR_TEST_BALANCED_DUAL_APPROACH='true';
 try{
  const {chooseApproachInterval,approachDueAt}=await import('../dashboard/approach-cadence.mjs');
  const {chooseBalancedSender,balancedSenderCount}=await import('../dashboard/waakg-control.mjs');
  assert.equal(chooseApproachInterval(90000),335000);
  assert.equal(approachDueAt({last_attempt_ms:1000,last_finished_ms:2000,interval_ms:90000}),337000);
  assert.equal(insideApproachWindow(new Date('2026-11-04T14:59:59Z')),true);
  assert.equal(insideApproachWindow(new Date('2026-11-04T15:00:00Z')),false);
  assert.equal(insideApproachWindow(new Date('2026-11-04T15:59:59Z')),false);
  assert.equal(insideApproachWindow(new Date('2026-11-04T16:00:00Z')),true);
  const first={session_id:'first',numberSuffix:'7336',connected:true},second={session_id:'second',numberSuffix:'2994',connected:true},other={session_id:'other',numberSuffix:'0000',connected:true};
  const items=[other,second,first];
  assert.equal(chooseBalancedSender(items,'first',[0,0]).sessionId,'first');
  assert.equal(chooseBalancedSender(items,'first',[1,0]).sessionId,'second');
  assert.equal(chooseBalancedSender(items,'second',[1,1]).sessionId,'first');
  assert.equal(chooseBalancedSender(items,'first',[45,44]).sessionId,'second');
  assert.equal(chooseBalancedSender(items,'second',[45,45]).reason,'PER_SENDER_DAILY_LIMIT');
  assert.equal(chooseBalancedSender([first,other],'first',[1,0]).sessionId,'first');
  assert.equal(chooseBalancedSender([second,other],'first',[0,0]).sessionId,'second');
  assert.equal(chooseBalancedSender([second],'first',[0,45]).reason,'PER_SENDER_DAILY_LIMIT');
  assert.equal(chooseBalancedSender([other],'first',[0,0]).reason,'NO_VERIFIED_SENDER');
  assert.equal(chooseBalancedSender([{...first,connected:false},second],'first',[0,44]).sessionId,'second');
  assert.equal(chooseBalancedSender([...items,{...first,session_id:'duplicate'}],'first',[1,0]).reason,'AMBIGUOUS_SENDER_IDENTITY');
  assert.equal(chooseBalancedSender([...items,{...first,session_id:'duplicate'}],'first',[1,0]).connected,false);
  const l=lead('Cota teste','5515999890200');
  const batchId=d.id(),itemId=d.id();
  d.run("INSERT INTO prospecting_batches(id,status,created_at,updated_at,origin) VALUES(?,'COMPLETED',?,?,'AUTONOMOUS')",batchId,at.toISOString(),at.toISOString());
  d.run("INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,attempt_at,created_at,sender_suffix) VALUES(?,?,?,?,'UNKNOWN',?,?,?)",itemId,batchId,l.id,l.phone,at.toISOString(),at.toISOString(),'7336');
  assert.equal(balancedSenderCount('7336','first',at),1);
  assert.equal(balancedSenderCount('7336','replacement',at),1);
  assert.equal(balancedSenderCount('2994','second',at),0);
 }finally{delete process.env.PROSPECTOR_TEST_BALANCED_DUAL_APPROACH;}
});
