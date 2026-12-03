import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
const temp=fs.mkdtempSync(os.tmpdir()+'/prospector-extra-queue-');
process.env.PROSPECTOR_DATA_DIR=temp;
delete process.env.PROSPECTOR_FORCE_OUTREACH_PAUSE;
delete process.env.PROSPECTOR_APPROACH_START_DATE;
const d=await import('../dashboard/db.mjs');
const {addTodayApproaches}=await import('../dashboard/prospecting-queue.mjs');
const {dailyApproachBudget}=await import('../dashboard/daily-approach-limit.mjs');
const at=new Date('2026-12-03T16:00:00Z');
const requestId='10000000-0000-4000-8000-000000000001';
function lead(n,consent=true,business='Empresa '+n){
 const l=d.addLead({business,city:'Itu',phone:'551198761'+String(n).padStart(4,'0'),contact_permission:consent,source:'MANUAL'}).lead;
 if(consent)d.audit('CONSENT_UPDATED',l.id,{permitted:true,evidence:'Autorização registrada para teste'});
 return l;
}
test('append same-day authorized leads only, idempotently, without changing normal daily budget',()=>{
 d.setSetting('paused',false);d.setSetting('autonomous_outreach_enabled',true);d.setSetting('daily_limit',2);d.setSetting('client_outreach_hours',null);
 const old=lead(1);const old2=lead(2);
 d.run("INSERT INTO prospecting_batches(id,status,created_at,updated_at,origin) VALUES('old','COMPLETED',?,?,'AUTONOMOUS')",at.toISOString(),at.toISOString());
 for(const l of [old,old2])d.run("INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,attempt_at,created_at) VALUES(?,'old',?,?,'SENT',?,?)",d.id(),l.id,l.phone,at.toISOString(),at.toISOString());
 lead(3);lead(4);lead(5,false);
 const suppressed=lead(6);d.run('INSERT INTO suppressions(phone,reason,created_at) VALUES(?,?,?)',suppressed.phone,'opt-out',at.toISOString());
 const result=addTodayApproaches({quantity:3,requestId},at);
 assert.equal(result.added,2);assert.equal(result.queued,2);assert.equal(result.limit,4);
 assert.deepEqual(addTodayApproaches({quantity:3,requestId},at),result);
 assert.equal(d.one("SELECT COUNT(*) n FROM prospecting_batch_items WHERE status='QUEUED'").n,2);
 assert.equal(d.getSetting('daily_limit'),2);
 assert.equal(dailyApproachBudget(at).limit,4);
 assert.equal(dailyApproachBudget(new Date('2026-12-04T16:00:00Z')).limit,2);
 assert.throws(()=>addTodayApproaches({quantity:1,requestId},at));
 assert.throws(()=>addTodayApproaches({quantity:0,requestId},at));
});
test('does not queue beyond the allowed window or while paused',()=>{
 const requestId='10000000-0000-4000-8000-000000000002';
 assert.throws(()=>addTodayApproaches({quantity:1,requestId},new Date('2026-12-03T23:00:00Z')));
 d.setSetting('paused',true);
 assert.throws(()=>addTodayApproaches({quantity:1,requestId},at));
});
test.after(()=>{d.db.close();fs.rmSync(temp,{recursive:true,force:true});});
