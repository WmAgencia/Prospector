import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
const temp=fs.mkdtempSync(os.tmpdir()+'/prospector-niches-');
process.env.PROSPECTOR_DATA_DIR=temp;
const db=await import('../dashboard/db.mjs');
const {approvalNiche,listApprovalNiches,setApprovalNichePriority,approvalNichePriority,listLeadApprovals,listApprovalDashboard}=await import('../dashboard/lead-approvals.mjs');
test('folder normalization merges equivalent niches and does not guess unknowns',()=>{
 assert.deepEqual(approvalNiche('Oficina mecânica'),approvalNiche(' OFICINAS MECÂNICAS '));
 assert.deepEqual(approvalNiche('barbearia'),approvalNiche('Barbearias'));
 assert.equal(approvalNiche(null).key,'__unclassified__');
 assert.equal(approvalNiche('Empresas').key,'__unclassified__');
 assert.notEqual(approvalNiche('Restaurantes').key,approvalNiche('Padarias').key);
});
test('folders include all approval statuses exactly once, independently of pagination',()=>{
 const leads=['Oficina mecânica','Oficinas Mecânicas','Barbearia',null,'Empresas'].map((segment,i)=>db.addLead({business:'Niche fixture '+i,phone:'55159876544'+i,segment,source:'MANUAL'}).lead);
 db.run('INSERT INTO suppressions(phone,reason,created_at) VALUES(?,?,?)',leads[2].phone,'test',db.now());
 const result=listApprovalNiches();
 assert.equal(result.total,5);
 assert.equal(result.folders.reduce((a,x)=>a+x.total,0),5);
 assert.equal(result.folders.find(f=>f.key==='barbearias').blocked,1);
 assert.equal(result.folders.find(f=>f.key==='__unclassified__').total,2);
 const first=listApprovalNiches({niche:'oficinas mecanicas',limit:1}),next=listApprovalNiches({niche:'oficinas mecanicas',limit:1,offset:1});
 assert.equal(first.folderTotal,2);
 assert.equal(next.items.length,1);
 assert.notEqual(first.items[0].id,next.items[0].id);
 assert.equal(db.one('SELECT COUNT(*) n FROM leads').n,5);
});
test('priority changes ordering only, never grants permission, deletes or reapproves leads',async()=>{
 const lead=db.one("SELECT * FROM leads WHERE segment='Oficina mecânica'");
 const other=db.one("SELECT * FROM leads WHERE segment='Oficinas Mecânicas'");
 assert.throws(()=>setApprovalNichePriority({niche:'oficinas mecanicas'}),/autorizados/);
 db.run('UPDATE leads SET contact_permission=1 WHERE id=?',lead.id);
 db.audit('CONSENT_UPDATED',lead.id,{permitted:true,evidence:'Customer opted in for commercial contact'});
 const before=db.all('SELECT id,contact_permission,stage FROM leads ORDER BY id');
 assert.equal(setApprovalNichePriority({niche:'oficinas mecanicas'}).priority.key,'oficinas mecanicas');
 const {orderNicheCandidates}=await import('../dashboard/prospecting-queue.mjs');
 const unrelated={id:'other',segment:'Padarias'};
 assert.deepEqual(orderNicheCandidates([unrelated,other,lead]).map(l=>l.id),[lead.id,unrelated.id,other.id]);
 assert.equal(listApprovalNiches().priority.key,'oficinas mecanicas');
 assert.throws(()=>setApprovalNichePriority({niche:'__unclassified__'}),/identificado/);
 assert.deepEqual(db.all('SELECT id,contact_permission,stage FROM leads ORDER BY id'),before);
 assert.equal(setApprovalNichePriority({clear:true}).priority,null);
 assert.equal(approvalNichePriority(),null);
 assert.deepEqual(orderNicheCandidates([unrelated,lead]).map(l=>l.id),[unrelated.id,lead.id]);
});
test('combined dashboard matches legacy list and folders including consent evidence and pagination',()=>{
 const before=db.all('SELECT id,contact_permission,stage FROM leads ORDER BY id');
 for(const status of ['ALL','AUTHORIZED','PENDING','BLOCKED']){
  const options={status,limit:1,offset:0,niche:'oficinas mecanicas',nicheOffset:1};
  const data=listApprovalDashboard(options);
  const legacy=listLeadApprovals(options);
  const {snapshotAt:_,...expected}=legacy;
  const {snapshotAt:__,...actual}=data.approvals;
  assert.deepEqual(actual,expected);
  assert.deepEqual(data.niches,listApprovalNiches({niche:options.niche,limit:1,offset:1}));
 }
 assert.deepEqual(db.all('SELECT id,contact_permission,stage FROM leads ORDER BY id'),before);
 const plan=db.all("EXPLAIN QUERY PLAN SELECT at,detail FROM audit WHERE lead_id=? AND action='CONSENT_UPDATED' ORDER BY at DESC LIMIT 1",'test');
 assert.ok(plan.some(row=>row.detail.includes('idx_audit_consent_lead_at')));
});
test.after(()=>{db.db.close();fs.rmSync(temp,{recursive:true,force:true});});
