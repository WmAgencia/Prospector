import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.PROSPECTOR_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'prospector-queue-health-'));
const db=await import('../dashboard/db.mjs');
const {queueHealth,reconcileOrphanPending}=await import('../dashboard/queue-health.mjs');
const {withDeadline}=await import('../dashboard/operation-timeouts.mjs');
const {daySP}=await import('../dashboard/radar.mjs');
const at=new Date(daySP()+'T14:00:00.000Z');
const ago=new Date(at.getTime()-20*60000).toISOString();
const lead=db.addLead({business:'Empresa de diagnóstico',phone:'5515999432876',source:'TEST'}).lead;
db.setSetting('paused',false);
db.setSetting('auto_initial',true);
db.setSetting('business_start',8);
db.setSetting('business_end',18);
db.setSetting('daily_limit',150);
const workflowId=db.id();
db.run('INSERT INTO workflows(id,name,is_default,version,steps,created_at,updated_at,enabled,segments_json) VALUES(?,?,?,?,?,?,?,?,?)',workflowId,'Fluxo de teste',1,1,'[]',ago,ago,1,'[]');
db.setSetting('autonomous_campaign_id',workflowId);
const executionId=db.id(),orphanId=db.id(),validId=db.id(),unknownId=db.id();
db.run("INSERT INTO executions(id,lead_id,workflow_id,version,steps,next_step,state,updated_at) VALUES(?,?,?,?,?,0,'SENDING',?)",executionId,lead.id,workflowId,1,'[]',ago);
const addJob=(j,e,status)=>db.run('INSERT INTO jobs(id,lead_id,execution_id,step_index,type,key,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',j,lead.id,e,0,'message',j,status,ago,ago);
addJob(orphanId,'missing-execution','PENDING');
addJob(validId,executionId,'PENDING');
addJob(unknownId,executionId,'UNKNOWN');
test('the queue diagnosis exposes why sends do not progress, without contact identifiers',()=>{
 const s=queueHealth({at,waStatus:'CONNECTED'});
 assert.equal(s.reason,'INITIAL_JOB_PENDING');
 assert.equal(s.alert,'STALE_INITIAL_PENDING');
 assert.ok(s.oldestPendingMinutes>=20);
 assert.equal(s.initialPending,2);
 assert.equal(s.invalidPending,1);
 assert.equal(JSON.stringify(s).includes(lead.phone),false);
 assert.equal(s.initialToday.limit,150);
 assert.equal(s.inventory.total,1);
 assert.equal(s.inventory.discoveredWithPhone,1);
 assert.equal(s.queue.total,0);
 assert.equal(s.discovery.target,150);
 assert.ok(s.uncertainReasons);
 assert.equal(JSON.stringify(s).includes('Empresa de diagnóstico'),false);
});
test('only definitely orphaned PENDING jobs are canceled; current or uncertain delivery is untouched',()=>{
 const result=reconcileOrphanPending({at});
 assert.equal(result.repaired,1);
 assert.equal(db.one('SELECT status FROM jobs WHERE id=?',orphanId).status,'CANCELLED');
 assert.equal(db.one('SELECT status FROM jobs WHERE id=?',validId).status,'PENDING');
 assert.equal(db.one('SELECT status FROM jobs WHERE id=?',unknownId).status,'UNKNOWN');
 assert.equal(db.one("SELECT COUNT(*) AS n FROM audit WHERE action='ORPHAN_PENDING_CANCELLED'").n,1);
});
test('diagnostics do not falsely report the system as ready when disconnected or paused',()=>{
 assert.equal(queueHealth({at,waStatus:'DISCONNECTED'}).reason,'WHATSAPP_OFFLINE');
 db.setSetting('paused',true);
 assert.equal(queueHealth({at,waStatus:'CONNECTED'}).reason,'PAUSED');
 db.setSetting('paused',false);
});
test('provider deadline always settles but does not initiate a retry',async()=>{
 let calls=0;
 await assert.rejects(()=>withDeadline(()=>{calls++;return new Promise(()=>{});},20,'Envio'),/requer revisão/);
 assert.equal(calls,1);
 assert.equal(await withDeadline(async()=>42,100,'Teste'),42);
});

test('autonomous queue reads real WA session and reports missing permission instead of disabled legacy automation',()=>{
 const originalCold=process.env.PROSPECTOR_COLD_FIRST_APPROACH;
 process.env.PROSPECTOR_COLD_FIRST_APPROACH='false';
 const lead=db.addLead({business:'Empresa Fictícia Sem Consentimento',phone:'5515987766554',source:'TEST',contact_permission:false}).lead;
 db.setSetting('autonomous_outreach_enabled',true);
 db.setSetting('paused',false);
 db.setSetting('auto_initial',false);
 try{
  const healthy=queueHealth({at,waStatus:'CONNECTED'});
  assert.equal(healthy.autonomousMode,true);
  assert.equal(healthy.waConnected,true);
  assert.equal(healthy.reason,'AWAITING_CONSENT');
  assert.ok(healthy.queue.awaitingConsent>=1);
  assert.equal(healthy.allowedNow,false);
  assert.equal(queueHealth({at,waStatus:'DISCONNECTED'}).reason,'WHATSAPP_OFFLINE');
  db.setSetting('paused',true);
  assert.equal(queueHealth({at,waStatus:'CONNECTED'}).reason,'PAUSED');
 }finally{
  if(originalCold===undefined)delete process.env.PROSPECTOR_COLD_FIRST_APPROACH;else process.env.PROSPECTOR_COLD_FIRST_APPROACH=originalCold;
  db.setSetting('autonomous_outreach_enabled',false);
  db.setSetting('auto_initial',true);
  db.setSetting('paused',false);
 }
});

test('enabled cold first approach reports the real autonomous inventory without granting consent',()=>{
 const previous=process.env.PROSPECTOR_COLD_FIRST_APPROACH;
 const lead=db.addLead({business:'Elegível para saudação',phone:'5515987766001',city:'Sorocaba',source:'TEST'}).lead;
 const blocked=db.addLead({business:'Não contatar',phone:'5515987766002',source:'TEST'}).lead;
 db.run('INSERT INTO suppressions(phone,reason,created_at) VALUES(?,?,?)',blocked.phone,'optout',db.now());
 db.setSetting('autonomous_outreach_enabled',true);db.setSetting('paused',false);
 try{
  process.env.PROSPECTOR_COLD_FIRST_APPROACH='true';
  const status=queueHealth({at,waStatus:'CONNECTED'});
  assert.equal(status.reason,'READY');
  assert.ok(status.queue.ready>=1);
  assert.equal(status.queue.awaitingConsent,0);
  assert.equal(status.eligibleWaiting,true);
  assert.equal(db.one('SELECT contact_permission FROM leads WHERE id=?',lead.id).contact_permission,0);
  assert.equal(JSON.stringify(status).includes(lead.phone),false);
  assert.equal(queueHealth({at:new Date(at.toISOString().slice(0,10)+'T10:59:59Z'),waStatus:'CONNECTED'}).reason,'OUTSIDE_WINDOW');
 }finally{
  if(previous===undefined)delete process.env.PROSPECTOR_COLD_FIRST_APPROACH;else process.env.PROSPECTOR_COLD_FIRST_APPROACH=previous;
  db.setSetting('autonomous_outreach_enabled',false);
 }
});

test('connected senders resting are reported as cooldown rather than ready',()=>{
 db.setSetting('paused',false);
 const status=queueHealth({at,waStatus:'CONNECTED',senderReady:false});
 assert.equal(status.reason,'SESSION_COOLDOWN');assert.equal(status.allowedNow,false);
 for(const reason of ['NO_VERIFIED_SENDER','AMBIGUOUS_SENDER_IDENTITY','PER_SENDER_DAILY_LIMIT']){
  const result=queueHealth({at,waStatus:'CONNECTED',senderReady:false,senderReason:reason});
  assert.equal(result.reason,reason);assert.equal(result.allowedNow,false);
 }
 assert.equal(queueHealth({at,waStatus:'DISCONNECTED',senderReady:false}).reason,'WHATSAPP_OFFLINE');
});

test('modern approach receipts use the requested local day and report the last accepted attempt',()=>{
 const reference=new Date('2025-05-14T14:00:00Z');
 const stamp='2025-05-14T13:55:00.000Z';
 const batchId=db.id(),itemId=db.id();
 db.run("INSERT INTO prospecting_batches(id,status,created_at,updated_at,origin) VALUES(?,'COMPLETED',?,?,'AUTONOMOUS')",batchId,stamp,stamp);
 db.run("INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,attempt_at,created_at,sender_suffix) VALUES(?,?,?,?,'SENT',?,?,?)",itemId,batchId,lead.id,lead.phone,stamp,stamp,'2994');
 try{
  const snapshot=queueHealth({at:reference,waStatus:'CONNECTED'});
  assert.equal(snapshot.approachToday.accepted,1);
  assert.equal(snapshot.lastConfirmedInitialAt,stamp);
  assert.equal(snapshot.lastConfirmedMinutes,5);
  assert.equal(queueHealth({at:new Date('2025-05-15T14:00:00Z'),waStatus:'CONNECTED'}).approachToday.accepted,0);
 }finally{
  db.run('DELETE FROM prospecting_batch_items WHERE id=?',itemId);
  db.run('DELETE FROM prospecting_batches WHERE id=?',batchId);
 }
});

test.after(()=>{db.db.close();fs.rmSync(process.env.PROSPECTOR_DATA_DIR,{recursive:true,force:true});});
