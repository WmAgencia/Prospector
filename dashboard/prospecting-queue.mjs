import {ownerProspectionPaused} from './prospection-pause.mjs';
// One explicitly approved list, persisted in the Prospector volume.
// Every send attempt is at least 90 seconds after the previous attempt.
// A send timeout is UNKNOWN and is never retried automatically.
import {db,id,one,all,run,tx,now,audit,getSetting,setSetting,getThread,addMessage} from './db.mjs';
import {daySP} from './radar.mjs';
import {dailyApproachBudget} from './daily-approach-limit.mjs';
import {reserveApproachCredit,settleApproachCredit,availableApproachCredits} from './tenant-credits.mjs';
import {APPROACH_CADENCE,chooseApproachInterval,approachDueAt,balancedApproachMode,BALANCED_INTERVAL_MS} from './approach-cadence.mjs';
import {operatorSelected,recordOperatorSelection} from './operator-outreach.mjs';
import {documentedOptIn} from './outreach-queue.mjs';
import {approvalNiche,approvalNichePriority} from './lead-approvals.mjs';
import {recontactDecision,latestOutreachAt,threeMonthsAfter} from './prospecting-recontact.mjs';
import {insideApproachWindow,isOutboundBusinessDay,prospectingWindowLabel} from './outreach-window.mjs';
import {isExcludedTestContact} from './test-contact-exclusion.mjs';
import {greetingForProspect,registerGreeting} from './prospecting-introduction.mjs';
import {reserveTextReceipt,acceptTextReceipt,unknownTextReceipt,extractTextMessageId} from './prospecting-text-receipts.mjs';
import {preflightNewStep} from './prospecting-chat-history.mjs';
import {queueNotice} from './notifications.mjs';
import {waRequest,selectedWaSession,waControlStatus,selectApproachSender,balancedSenderCount,BALANCED_SENDER_LIMIT} from './waakg-control.mjs';
import {bindLeadSession,rotationCursor,advanceRotation,managedSessions} from './waakg-session-registry.mjs';

export const APPROACH_INTERVAL_MS=balancedApproachMode()?BALANCED_INTERVAL_MS:90_000;
// Railway production always requires documented permission; tests may opt in explicitly.
export const requiresDocumentedOptIn=()=>process.env.PROSPECTOR_COLD_FIRST_APPROACH!=='true'&&(process.env.PROSPECTOR_REQUIRE_DOCUMENTED_OPTIN==='true'||process.env.NODE_ENV==='production'||!!process.env.RAILWAY_ENVIRONMENT);
db.exec("CREATE TABLE IF NOT EXISTS prospecting_batches(id TEXT PRIMARY KEY,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)");
db.exec("CREATE TABLE IF NOT EXISTS prospecting_batch_items(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES prospecting_batches(id),lead_id TEXT NOT NULL REFERENCES leads(id),phone TEXT NOT NULL,status TEXT NOT NULL,attempt_at TEXT,error TEXT,created_at TEXT NOT NULL,UNIQUE(batch_id,lead_id))");
db.exec("CREATE INDEX IF NOT EXISTS idx_prospecting_batch_items ON prospecting_batch_items(status,batch_id,created_at)");
if(!db.prepare('PRAGMA table_info(prospecting_batches)').all().some(x=>x.name==='origin'))
 db.exec("ALTER TABLE prospecting_batches ADD COLUMN origin TEXT NOT NULL DEFAULT 'MANUAL'");
db.exec("CREATE TABLE IF NOT EXISTS prospecting_send_clock(id INTEGER PRIMARY KEY CHECK(id=1),last_attempt_ms INTEGER NOT NULL DEFAULT 0)");
if(!db.prepare('PRAGMA table_info(prospecting_send_clock)').all().some(c=>c.name==='interval_ms')){
 db.exec('ALTER TABLE prospecting_send_clock ADD COLUMN interval_ms INTEGER NOT NULL DEFAULT 90000');
 run('UPDATE prospecting_send_clock SET interval_ms=?',chooseApproachInterval(90000));
}
run('INSERT OR IGNORE INTO prospecting_send_clock(id,last_attempt_ms,interval_ms) VALUES(1,0,?)',chooseApproachInterval());
if(!db.prepare('PRAGMA table_info(prospecting_send_clock)').all().some(c=>c.name==='last_finished_ms'))db.exec('ALTER TABLE prospecting_send_clock ADD COLUMN last_finished_ms INTEGER NOT NULL DEFAULT 0');
if(!db.prepare('PRAGMA table_info(prospecting_batch_items)').all().some(c=>c.name==='sender_suffix'))db.exec('ALTER TABLE prospecting_batch_items ADD COLUMN sender_suffix TEXT');
if(balancedApproachMode())run('UPDATE prospecting_send_clock SET interval_ms=? WHERE id=1 AND interval_ms<>?',BALANCED_INTERVAL_MS,BALANCED_INTERVAL_MS);
// Crash safety: an interrupted network send may have been delivered.
run("UPDATE prospecting_batch_items SET status='UNKNOWN',error='Processo interrompido; conferir no WhatsApp' WHERE status='SENDING'");

function eligibleLead(leadId,ignoreQueueItemId='',operatorApproved=false,automaticApproved=false){
 const l=one("SELECT id,business,phone,stage,contact_permission FROM leads WHERE id=?",leadId);
 if(!l||!l.phone||isExcludedTestContact(l.phone))return null;
 if(ignoreQueueItemId&&one('SELECT phone FROM prospecting_batch_items WHERE id=?',ignoreQueueItemId)?.phone!==l.phone)return null;
 if(!recontactDecision(l,Date.now(),ignoreQueueItemId).eligible)return null;
 // Production safeguard: public business contact details and operator selection
 // are NOT evidence of WhatsApp marketing permission. Validate again at send time.
 // Abordagem fria liberada pelo operador dispensa opt-in prévio (nome vem da empresa).
 if(requiresDocumentedOptIn()&&!documentedOptIn(l.id))return null;
 if(!documentedOptIn(l.id)&&!operatorApproved&&!automaticApproved&&!(ignoreQueueItemId&&operatorSelected(l.id)))return null;
 if(one('SELECT phone FROM suppressions WHERE phone=?',l.phone))return null;


 if(one("SELECT 1 FROM prospecting_batch_items WHERE (lead_id=? OR phone=?) AND id<>? AND status IN ('QUEUED','SENDING','UNKNOWN') LIMIT 1",l.id,l.phone,ignoreQueueItemId))return null;
 return l;
}
function currentBatch(){
 return one("SELECT * FROM prospecting_batches WHERE status='ACTIVE' ORDER BY created_at ASC LIMIT 1");
}
// Um lote que ficou ACTIVE além do seu dia trava o ciclo seguinte: as 07:00 de
// amanhã recusariam carregar a fila nova. Encerra lotes de dias anteriores sem
// tocar em itens já enviados ou com entrega incerta.
function closeStaleBatch(at=new Date()){
 const batch=currentBatch();
 if(!batch)return null;
 const created=Date.parse(batch.created_at);
 if(!Number.isFinite(created))return null;
 // Só expira lote de dia ANTERIOR. Lote do mesmo dia (ou com data futura por
 // desvio de relógio) continua válido.
 const batchDay=daySP(new Date(created)),today=daySP(at);
 if(batchDay>=today)return null;
 const pending=one("SELECT COUNT(*) AS n FROM prospecting_batch_items WHERE batch_id=? AND status='QUEUED'",batch.id)?.n||0;
 // Even an ACTIVE batch with only UNKNOWN/SENT/SKIPPED rows must expire.
 // Otherwise it blocks the next business day's 80-person queue indefinitely.
 run("UPDATE prospecting_batch_items SET status='CANCELLED',error='Janela encerrada; lote expirado' WHERE batch_id=? AND status='QUEUED'",batch.id);
 run("UPDATE prospecting_batches SET status='EXPIRED',updated_at=? WHERE id=? AND status='ACTIVE'",now(),batch.id);
 audit('PROSPECTING_BATCH_EXPIRED',null,{batchId:batch.id,cancelled:pending});
 return {status:'EXPIRED',batchId:batch.id,cancelled:pending};
}
// Operador liberou a abordagem fria (2026-11-04). O opt-in por contato continua
// valendo para o Groq: a primeira resposta da pessoa é o que libera a conversa.
export const coldFirstApproachEnabled=()=>process.env.PROSPECTOR_COLD_FIRST_APPROACH==='true';
// Read-only inventory using the sender's eligibility checks. Consent statistics
// from legacy workflows do not describe the autonomous first-greeting queue.
export function autonomousReadyCount(at=new Date()){
 const rows=all("SELECT id,business,city,phone,stage FROM leads WHERE phone IS NOT NULL ORDER BY created_at DESC LIMIT 6000");
 const byIdentity=new Map();
 for(const lead of rows){const key=businessIdentity(lead);if(key){if(!byIdentity.has(key))byIdentity.set(key,[]);byIdentity.get(key).push(lead);}}
 const keys=new Set();let ready=0;
 for(const lead of rows){
  if(!['DISCOVERED','NO_INTEREST'].includes(lead.stage)||!recontactDecision(lead,at.getTime()).eligible||!eligibleLead(lead.id,'',false,true))continue;
  const key=businessIdentity(lead);
  if(key&&(keys.has(key)||(byIdentity.get(key)||[]).some(other=>other.id!==lead.id&&unsafeSister(other,at.getTime()))))continue;
  ready++;if(key)keys.add(key);
 }
 return ready;
}
export function approachQueueStatus(){
 const b=currentBatch();
 const clock=one('SELECT last_attempt_ms,last_finished_ms,interval_ms FROM prospecting_send_clock WHERE id=1');
 const waiting=one("SELECT COUNT(*) AS n FROM prospecting_batch_items WHERE status='QUEUED'")?.n||0;
 const unknown=one("SELECT COUNT(*) AS n FROM prospecting_batch_items WHERE status='UNKNOWN'")?.n||0;
 const sent=one("SELECT COUNT(*) AS n FROM prospecting_batch_items WHERE status='SENT'")?.n||0;
 return {active:!!b,batchId:b?.id||null,origin:b?.origin||null,automaticEnabled:getSetting('autonomous_outreach_enabled',false)===true,startDate:process.env.PROSPECTOR_APPROACH_START_DATE||null,window:prospectingWindowLabel(),waiting,sent,unknown,
  intervalSeconds:clock.interval_ms/1000,cadence:APPROACH_CADENCE,senderRotation:{mode:'round_robin',sessions:managedSessions().length,lastSession:rotationCursor()},nextEarliestAt:b&&waiting?new Date(Math.max(Date.now(),approachDueAt(clock))).toISOString():null,
  status:b?.status||'IDLE',dailyBudget:dailyApproachBudget(),availableCredits:availableApproachCredits(),repliesIndependent:true,requiresDocumentedOptIn:requiresDocumentedOptIn(),requiresOperatorApproval:false};
}
export function enqueueApprovedApproaches(input={}){
 if(input.operatorApproved===true&&input.offerType!==undefined&&!['portfolio','promotion','corporate'].includes(input.offerType))return {status:400,body:{error:'Tipo de oferta inválido'}};
 const ids=Array.isArray(input.leadIds)?[...new Set(input.leadIds.map(v=>String(v||'')))]:[];
 if(input.approve!==true||ids.length<1||ids.length>1000||ids.some(v=>!/^[a-f0-9-]{36}$/i.test(v)))return {status:400,body:{error:'Selecione empresas e confirme a inclusão na fila'}};
 const result=tx(()=>{
  if(currentBatch())return {status:409,body:{error:'Já existe uma fila em andamento. Conclua ou cancele antes de iniciar outra.'}};
  const approved=ids.map(leadId=>eligibleLead(leadId,'',input.operatorApproved===true)).filter(Boolean);
  if(process.env.PROSPECTOR_TENANT_ID&&approved.length>availableApproachCredits())return {status:402,body:{error:'Saldo insuficiente para esta seleção. Reduza a lista ou solicite uma recarga.'}};
  if(!approved.length)return {status:403,body:{error:input.operatorApproved===true?'Nenhuma selecionada está elegível para abordagem. Confira bloqueios, contatos anteriores e atendimento humano.':'Nenhuma selecionada tem autorização de contato documentada. Confirme a seleção manual no painel para aprovar a primeira abordagem.'}};
  const batchId=id(),at=now();
  run('INSERT INTO prospecting_batches(id,status,created_at,updated_at) VALUES(?,?,?,?)',batchId,'ACTIVE',at,at);
  for(const l of approved){
   const itemId=id();
   run('INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,created_at) VALUES(?,?,?,?,?,?)',itemId,batchId,l.id,l.phone,'QUEUED',at);
   if(input.operatorApproved===true)recordOperatorSelection({itemId,batchId,leadId:l.id,offerType:input.offerType||'portfolio'});
  }
  audit('PROSPECTING_BATCH_APPROVED',null,{batchId,selected:ids.length,queued:approved.length,excluded:ids.length-approved.length,cadence:APPROACH_CADENCE});
  return {status:202,body:{ok:true,batchId,queued:approved.length,excluded:ids.length-approved.length,intervalSeconds:approachQueueStatus().intervalSeconds,cadence:APPROACH_CADENCE,started:false}};
 });
 return result;
}
export function cancelApproachQueue(){
 const batch=currentBatch();
 if(!batch)return {ok:true,cancelled:0,active:false};
 const result=tx(()=>{
  run("UPDATE prospecting_batches SET status='CANCELLED',updated_at=? WHERE id=?",now(),batch.id);
  const count=run("UPDATE prospecting_batch_items SET status='CANCELLED' WHERE batch_id=? AND status='QUEUED'",batch.id).changes;
  audit('PROSPECTING_BATCH_CANCELLED',null,{batchId:batch.id,remaining:count});
  return {ok:true,cancelled:count,active:false};
 });
 return result;
}
// Enrollment uses the same durable queue and 90-second clock as manual selections.
// This authorization is limited to the autonomous research program. It does
// not invent customer consent, override opt-outs, or contact existing clients.
const normalizeIdentity=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const businessIdentity=l=>l?.business&&l?.city?normalizeIdentity(l.city)+'|'+normalizeIdentity(l.business):'';
function unsafeSister(sibling,at){
 if(['INTERESTED','CONVERSING','CLOSED_WON'].includes(sibling.stage))return true;
 if(sibling.phone&&one('SELECT 1 FROM suppressions WHERE phone=?',sibling.phone))return true;
 const last=latestOutreachAt(sibling.id,sibling.phone);
 const due=last?threeMonthsAfter(new Date(last)):null;
 return !!due&&Date.parse(due)>at;
}
// Priority only changes ordering of already authorized, eligible recipients.
function priorityMatch(lead,priority){
 return !!priority&&approvalNiche(lead.segment).key===priority.key&&documentedOptIn(lead.id||lead.lead_id);
}
export function orderNicheCandidates(rows,priority=approvalNichePriority(),matches=priorityMatch){
 if(!priority)return rows;
 const first=[],rest=[];
 for(const lead of rows)(matches(lead,priority)?first:rest).push(lead);
 return first.concat(rest);
}
function priorityCandidates(at,priority){
 if(!priority)return [];
 const rows=all("SELECT id,business,city,phone,stage,segment FROM leads WHERE phone IS NOT NULL ORDER BY created_at DESC,id");
 const byIdentity=new Map();
 for(const lead of rows){const key=businessIdentity(lead);if(key){if(!byIdentity.has(key))byIdentity.set(key,[]);byIdentity.get(key).push(lead);}}
 const keys=new Set(),selected=[];
 for(const lead of rows){
  if(!['DISCOVERED','NO_INTEREST'].includes(lead.stage)||!priorityMatch(lead,priority)||!eligibleLead(lead.id,'',false,true))continue;
  const key=businessIdentity(lead);
  if(key&&(keys.has(key)||(byIdentity.get(key)||[]).some(other=>other.id!==lead.id&&unsafeSister(other,at.getTime()))))continue;
  selected.push(lead);if(key)keys.add(key);
 }
 return selected;
}
function nextAutonomousItem(batch,at,remaining){
 const pending=all("SELECT i.*,l.segment,l.business,l.city FROM prospecting_batch_items i JOIN leads l ON l.id=i.lead_id WHERE i.batch_id=? AND i.status='QUEUED' ORDER BY i.created_at,i.id",batch.id);
 const priority=approvalNichePriority();
 if(!priority)return pending[0]||null;
 const preferred=pending.find(row=>priorityMatch({id:row.lead_id,segment:row.segment},priority)&&eligibleLead(row.lead_id,row.id,false,true));
 if(preferred)return {...preferred,prioritySelected:true};
 // The active batch may not contain this niche. Add at most one valid lead at
 // a time, preserving all queued rows and the existing daily budget/cadence.
 if(remaining>0){
  const candidate=priorityCandidates(at,priority).find(l=>!one('SELECT 1 FROM prospecting_batch_items WHERE batch_id=? AND lead_id=?',batch.id,l.id));
  if(candidate){
   const inserted=tx(()=>{
    if(currentBatch()?.id!==batch.id||approvalNichePriority()?.key!==priority.key||!documentedOptIn(candidate.id)||!eligibleLead(candidate.id,'',false,true))return null;
    const itemId=id();
    const changed=run("INSERT OR IGNORE INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,created_at) VALUES(?,?,?,?,'QUEUED',?)",itemId,batch.id,candidate.id,candidate.phone,now()).changes;
    if(!changed)return null;
    audit('APPROACH_NICHE_PRIORITY_QUEUED',candidate.id,{batchId:batch.id,niche:priority.key});
    return one('SELECT * FROM prospecting_batch_items WHERE id=?',itemId);
   });
   if(inserted)return {...inserted,prioritySelected:true};
  }
 }
 return pending[0]||null;
}
export function enrollAutonomousApproaches({at=new Date(),maxBatch=100}={}){
 if(ownerProspectionPaused())return {status:'PAUSED_BY_OWNER'};
 if(getSetting('autonomous_outreach_enabled',false)!==true)return {status:'DISABLED'};
 if(getSetting('paused',true))return {status:'PAUSED'};
 closeStaleBatch(at);
 if(currentBatch())return {status:'ACTIVE'};
 if(!insideApproachWindow(at))return {status:'OUTSIDE_WINDOW'};
 const remaining=dailyApproachBudget(at).remaining;
 if(remaining<=0)return {status:'DAILY_LIMIT'};
 maxBatch=Math.min(Number(maxBatch)||100,100,remaining);
 const atMs=at.getTime();
 const rows=orderNicheCandidates(all("SELECT id,business,city,phone,stage,contact_permission,segment FROM leads WHERE phone IS NOT NULL ORDER BY created_at DESC LIMIT 6000"));
 const byIdentity=new Map();
 for(const lead of rows){const key=businessIdentity(lead);if(key){if(!byIdentity.has(key))byIdentity.set(key,[]);byIdentity.get(key).push(lead);}}
 const selected=[],keys=new Set();
 for(const lead of rows){
  if(selected.length>=Math.max(1,Math.min(100,Number(maxBatch)||100)))break;
  if(!['DISCOVERED','NO_INTEREST'].includes(lead.stage))continue;
  if(!recontactDecision(lead,atMs).eligible)continue;
  // Match the send-time permission check before creating an autonomous batch.
  if(!eligibleLead(lead.id,'',false,true))continue;
  const key=businessIdentity(lead);
  if(key&&(keys.has(key)||(byIdentity.get(key)||[]).some(other=>other.id!==lead.id&&unsafeSister(other,atMs))))continue;
  selected.push(lead);if(key)keys.add(key);
 }
 if(!selected.length)return {status:'NO_ELIGIBLE_LEADS'};
 return createAutonomousBatch(selected,at);
}
function createAutonomousBatch(selected,at=new Date()){
 return tx(()=>{
  if(currentBatch())return {status:'ACTIVE'};
  const batchId=id(),created=at.toISOString();
  run("INSERT INTO prospecting_batches(id,status,created_at,updated_at,origin) VALUES(?,'ACTIVE',?,?,'AUTONOMOUS')",batchId,created,created);
  let queued=0;
  for(const lead of selected){
   // Recheck eligibility inside the transaction, including manual queue changes.
   if(!eligibleLead(lead.id,'',false,true))continue;
   run("INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,created_at) VALUES(?,?,?,?,'QUEUED',?)",id(),batchId,lead.id,lead.phone,created);
   queued++;
  }
  if(!queued){run('DELETE FROM prospecting_batches WHERE id=?',batchId);return {status:'NO_ELIGIBLE_LEADS'};}
  audit('AUTONOMOUS_APPROACH_BATCH',null,{batchId,queued,window:prospectingWindowLabel(),cadence:APPROACH_CADENCE,threeCalendarMonths:true});
  return {status:'QUEUED',batchId,queued};
 });
}
// Pré-aquecimento 07:00–08:00: a pesquisa do dia já virou leads no CRM, então a
// fila nasce antes da janela e o trabalhador envia a partir das 08:00, 90s cada.
export function preloadApproachQueue({at=new Date(),maxBatch=100}={}){
 if(getSetting('paused',true))return {status:'PAUSED'};
 if(!isOutboundBusinessDay(at))return {status:'OUTSIDE_WINDOW'};
 closeStaleBatch(at);
 if(currentBatch())return {status:'ACTIVE'};
 const remaining=dailyApproachBudget(at).remaining;
 if(remaining<=0)return {status:'DAILY_LIMIT'};
 maxBatch=Math.min(Number(maxBatch)||100,100,remaining);
 const atMs=at.getTime();
 const priority=approvalNichePriority();
 const recent=all("SELECT id,business,city,phone,stage,contact_permission,segment FROM leads WHERE phone IS NOT NULL AND created_at>=? ORDER BY created_at DESC LIMIT 3000",new Date(atMs-18*3600_000).toISOString());
 const prioritized=priorityCandidates(at,priority),seen=new Set(prioritized.map(l=>l.id));
 const rows=prioritized.concat(recent.filter(l=>!seen.has(l.id)));
 const selected=[];
 for(const lead of rows){
  if(selected.length>=Math.max(1,Math.min(300,Number(maxBatch)||200)))break;
  if(!['DISCOVERED','NO_INTEREST'].includes(lead.stage))continue;
  if(!recontactDecision(lead,atMs).eligible)continue;
  // Match the send-time permission check before creating an autonomous batch.
  if(!eligibleLead(lead.id,'',false,true))continue;
  selected.push(lead);
 }
 if(!selected.length)return {status:'NO_ELIGIBLE_LEADS'};
 return createAutonomousBatch(selected,at);
}

// Explicit same-day additions preserve the send worker's normal safeguards.
export function addTodayApproaches({quantity,requestId}={},at=new Date()){
 if(!Number.isInteger(quantity)||quantity<1||quantity>250||typeof requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(requestId))throw Error('Informe uma quantidade de 1 a 250.');
 return tx(()=>{
  const day=daySP(at),prior=one("SELECT detail FROM audit WHERE action='TODAY_APPROACHES_ADDED' AND json_extract(detail,'$.requestId')=? LIMIT 1",requestId);
  if(prior){const detail=JSON.parse(prior.detail);if(detail.day!==day||detail.requested!==quantity)throw Error('Solicitação já utilizada.');return detail;}
  if(ownerProspectionPaused()||getSetting('paused',true)||getSetting('autonomous_outreach_enabled',false)!==true)throw Error('Operação pausada ou desativada. Nenhum contato adicionado.');
  if(!insideApproachWindow(at))throw Error('Fora do horário de abordagem de hoje.');
  closeStaleBatch(at);
  let batch=currentBatch();
  if(batch&&batch.origin!=='AUTONOMOUS')throw Error('Existe um lote manual ativo. Aguarde sua conclusão.');
  const budget=dailyApproachBudget(at);
  const pending=batch?(one("SELECT COUNT(*) n FROM prospecting_batch_items WHERE batch_id=? AND status='QUEUED'",batch.id)?.n||0):0;
  const capacity=Math.max(0,250-budget.counted-pending);
  const credits=availableApproachCredits();
  const target=Math.min(quantity,capacity,credits==null?250:Math.max(0,credits-pending));
  if(target<1)throw Error('Sem capacidade diária ou créditos disponíveis.');
  const rows=orderNicheCandidates(all("SELECT id,business,city,phone,stage,segment FROM leads WHERE phone IS NOT NULL ORDER BY created_at DESC LIMIT 6000"));
  const groups=new Map();
  for(const lead of rows){const key=businessIdentity(lead);if(key){if(!groups.has(key))groups.set(key,[]);groups.get(key).push(lead);}}
  const chosen=[],keys=new Set();
  for(const lead of rows){
   if(chosen.length>=target)break;
   if(!['DISCOVERED','NO_INTEREST'].includes(lead.stage)||!documentedOptIn(lead.id)||!eligibleLead(lead.id,'',false,true))continue;
   if(batch&&one('SELECT 1 FROM prospecting_batch_items WHERE batch_id=? AND lead_id=?',batch.id,lead.id))continue;
   const key=businessIdentity(lead);
   if(key&&(keys.has(key)||(groups.get(key)||[]).some(other=>other.id!==lead.id&&(unsafeSister(other,at.getTime())||one("SELECT 1 FROM prospecting_batch_items WHERE lead_id=? AND status IN ('QUEUED','SENDING','UNKNOWN')",other.id)))))continue;
   chosen.push(lead);if(key)keys.add(key);
  }
  if(!chosen.length)throw Error('Nenhum lead autorizado e elegível disponível.');
  const created=at.toISOString();
  if(!batch){batch={id:id()};run("INSERT INTO prospecting_batches(id,status,created_at,updated_at,origin) VALUES(?,'ACTIVE',?,?,'AUTONOMOUS')",batch.id,created,created);}
  for(const lead of chosen)run("INSERT INTO prospecting_batch_items(id,batch_id,lead_id,phone,status,created_at) VALUES(?,?,?,?,'QUEUED',?)",id(),batch.id,lead.id,lead.phone,created);
  const limit=Math.min(250,Math.max(budget.limit,budget.counted+pending+chosen.length));
  setSetting('daily_approach_override',{day,limit});
  const result={requestId,day,requested:quantity,added:chosen.length,queued:pending+chosen.length,limit,batchId:batch.id};
  audit('TODAY_APPROACHES_ADDED',null,result);
  return result;
 });
}

let locked=false;
export async function tickApproachQueue(deps={}){
 if(ownerProspectionPaused())return {status:'PAUSED_BY_OWNER'};
 if(locked)return {status:'BUSY'};
 const {currentTime=()=>Date.now(),getWaStatus=waControlStatus,getSession=selectedWaSession,send=waRequest}=deps;
 locked=true;
 try{
  const time=currentTime(),batch=currentBatch();
  if(!batch)return {status:'IDLE'};
  if(batch.origin==='AUTONOMOUS'&&getSetting('paused',true))return {status:'PAUSED'};
  if(batch.origin==='AUTONOMOUS'&&getSetting('autonomous_outreach_enabled',false)!==true)return {status:'DISABLED'};
  const expired=closeStaleBatch(new Date(time));
  if(expired)return expired;
  if(!insideApproachWindow(new Date(time)))return {status:'OUTSIDE_WINDOW'};
  if(dailyApproachBudget(new Date(time)).remaining===0)return {status:'DAILY_LIMIT',limit:dailyApproachBudget(new Date(time)).limit};
  const clock=one('SELECT last_attempt_ms,last_finished_ms,interval_ms FROM prospecting_send_clock WHERE id=1');
  const priorityAtSelection=approvalNichePriority()?.key;
  const next=batch.origin==='AUTONOMOUS'?nextAutonomousItem(batch,new Date(time),dailyApproachBudget(new Date(time)).remaining):one("SELECT * FROM prospecting_batch_items WHERE batch_id=? AND status='QUEUED' ORDER BY created_at,id LIMIT 1",batch.id);
  if(!next){run("UPDATE prospecting_batches SET status='COMPLETED',updated_at=? WHERE id=? AND status='ACTIVE'",now(),batch.id);return {status:'COMPLETED'};}
  if(time<approachDueAt(clock))return {status:'WAITING',remainingMs:approachDueAt(clock)-time};
  if(!eligibleLead(next.lead_id,next.id,false,batch.origin==='AUTONOMOUS')){
   run("UPDATE prospecting_batch_items SET status='SKIPPED',error='Elegibilidade alterada',attempt_at=? WHERE id=?",now(),next.id);
   return {status:'SKIPPED'};
  }
  const rotating=!deps.getWaStatus&&!deps.getSession;
  const wa=rotating?await selectApproachSender(new Date(time)):await getWaStatus(),session=rotating?wa.sessionId:(getSession()||wa.sessionId);
  if(!wa.connected||!session)return {status:wa.reason||'OFFLINE'};
  if(process.env.PROSPECTOR_TENANT_ID&&!getSetting('training_active',null))return {status:'TRAINING_REVIEW_REQUIRED'};
  const recipient=one('SELECT name,business FROM leads WHERE id=?',next.lead_id);
  const message=greetingForProspect(recipient,new Date(time));
  // A brand-new step has no transport attempt yet. Inspect the same sender's
  // actual WhatsApp conversation before reserving the first POST.
  // Unit tests using mock transport remain isolated from the live gateway.
  const fetchHistory=deps.fetchHistory||(rotating?waRequest:null);
  if(fetchHistory){
   const proof=await preflightNewStep({sessionId:session,jid:next.phone+'@s.whatsapp.net',
    kind:'TEXT',text:message,at:new Date(time),fetchChat:fetchHistory});
   if(proof.state==='UNAVAILABLE')return {status:'HISTORY_UNAVAILABLE'};
   if(proof.state!=='CLEAR'){
    run("UPDATE prospecting_batch_items SET status='SKIPPED',error=? WHERE id=? AND status='QUEUED'",
     'Conversa já contém saudação semelhante; verificar antes de enviar',next.id);
    queueNotice('preflight-greeting:'+next.id,'PITCH_DELIVERY_ISSUE',
     '*Prospector — conferir saudação existente*\nContato: '+next.phone+
     '\nA primeira mensagem já aparece no WhatsApp ou possui correspondência ambígua. Nenhum novo disparo foi feito.\nhttps://wa.me/'+next.phone,next.lead_id);
    audit('PROSPECT_GREETING_PREFLIGHT_HELD',next.lead_id,{state:proof.state,sessionId:session});
    return {status:'HISTORY_CONFLICT',reason:proof.state};
   }
  }
  if(!reserveApproachCredit(next.id))return {status:'NO_CREDITS'};
  // Transaction reserves the global clock *before* invoking the provider.
  // Timestamp can only move forward. The interval is enforced after restarts.
  const reserved=tx(()=>{
   if(!currentBatch()||currentBatch().id!==batch.id)return false;
   const latest=one('SELECT last_attempt_ms,last_finished_ms,interval_ms FROM prospecting_send_clock WHERE id=1');
   const nowMs=currentTime();
   if(nowMs<approachDueAt(latest)||!insideApproachWindow(new Date(nowMs)))return false;
   if(dailyApproachBudget(new Date(nowMs)).remaining===0)return false;
   if(batch.origin==='AUTONOMOUS'&&getSetting('paused',true))return false;
   if(batch.origin==='AUTONOMOUS'&&getSetting('autonomous_outreach_enabled',false)!==true)return false;
   if(one('SELECT status FROM prospecting_batch_items WHERE id=?',next.id)?.status!=='QUEUED')return false;
   if(!eligibleLead(next.lead_id,next.id,false,batch.origin==='AUTONOMOUS'))return false;
   // Re-evaluate a changed priority before reserving the next transport attempt.
   if(batch.origin==='AUTONOMOUS'&&priorityAtSelection!==approvalNichePriority()?.key)return false;
   if(next.prioritySelected&&!documentedOptIn(next.lead_id))return false;
   if(rotating&&rotationCursor()!==wa.cursor)return false;
   if(rotating&&balancedApproachMode()&&(!wa.numberSuffix||balancedSenderCount(wa.numberSuffix,session,new Date(nowMs))>=BALANCED_SENDER_LIMIT))return false;
   // Reserve both the attempt and its next random interval atomically. Polling,
   // failures and process restarts never reroll or shorten the chosen wait.
   run('UPDATE prospecting_send_clock SET last_attempt_ms=?,interval_ms=? WHERE id=1',nowMs,chooseApproachInterval(latest.interval_ms));
   bindLeadSession(next.lead_id,session);
   if(rotating)advanceRotation(session);
   run("UPDATE prospecting_batch_items SET status='SENDING',attempt_at=?,sender_suffix=? WHERE id=? AND status='QUEUED'",new Date(nowMs).toISOString(),wa.numberSuffix||null,next.id);
   // No duplicate recipient attempts even after crashes.
   run('INSERT OR IGNORE INTO initial_contacts(lead_id,phone,status,job_id,created_at) VALUES(?,?,?,?,?)',next.lead_id,next.phone,'UNKNOWN',next.id,new Date(nowMs).toISOString());
   return true;
  });
  if(!reserved){settleApproachCredit(next.id,false);return {status:'WAITING'};}
  try{
   reserveTextReceipt({leadId:next.lead_id,greetingId:next.id,kind:'GREETING',sessionId:session,jid:next.phone+'@s.whatsapp.net'});
   const result=await send('/api/messages/'+encodeURIComponent(session)+'/'+encodeURIComponent(next.phone+'@s.whatsapp.net')+'/send',{method:'POST',data:{message:{text:message}}});
   run('UPDATE prospecting_send_clock SET last_finished_ms=MAX(last_finished_ms,?) WHERE id=1',currentTime());
   if(result.status!==true)throw Error('Gateway não confirmou envio');
   const receipt=acceptTextReceipt({leadId:next.lead_id,greetingId:next.id,kind:'GREETING',providerId:extractTextMessageId(result)});
   settleApproachCredit(next.id,true);
   audit('PROSPECT_GREETING_GATEWAY_ACCEPTED',next.lead_id,{hasMessageId:receipt.hasProviderId,notDeviceDelivery:true});
   run("UPDATE prospecting_batch_items SET status='SENT',error=NULL WHERE id=?",next.id);
   run("UPDATE initial_contacts SET status='SENT' WHERE job_id=?",next.id);
   const lead=one('SELECT * FROM leads WHERE id=?',next.lead_id);
   const thread=getThread(lead.id,next.phone+'@s.whatsapp.net');
   addMessage({threadId:thread.id,providerId:'prospect-queue:'+next.id,direction:'out',body:message,status:'sent'});
   registerGreeting({leadId:lead.id,greetingId:next.id,sessionId:session});
   if(lead.stage==='NO_INTEREST')run("UPDATE leads SET stage='CONTACTED',last_activity_at=? WHERE id=?",now(),lead.id);
   audit('PROSPECTING_GREETING_ACCEPTED',lead.id,{batchId:batch.id,intervalSeconds:clock.interval_ms/1000,cadence:APPROACH_CADENCE});
   return {status:'SENT',batchId:batch.id};
  }catch(error){
   unknownTextReceipt({leadId:next.lead_id,greetingId:next.id,kind:'GREETING',error:String(error?.message||error)});
   settleApproachCredit(next.id,false);
   run('UPDATE prospecting_send_clock SET last_finished_ms=MAX(last_finished_ms,?) WHERE id=1',currentTime());
   run("UPDATE prospecting_batch_items SET status='UNKNOWN',error='Entrega incerta; verificar manualmente' WHERE id=?",next.id);
   audit('PROSPECTING_GREETING_UNKNOWN',next.lead_id,{batchId:batch.id});
   // Failure-closed: one ambiguous autonomous delivery pauses the entire
   // prospecting queue. Never try another recipient until a human reviews
   // the gateway and resumes; the unknown item is never automatically retried.
   if(batch.origin==='AUTONOMOUS'){
    setSetting('paused',true);
    audit('AUTONOMOUS_OUTREACH_PAUSED_UNCERTAIN',null,{batchId:batch.id,manualReviewRequired:true});
    console.warn('[automatic approach] paused: uncertain gateway delivery');
   }
   return {status:'UNKNOWN',batchId:batch.id};
  }
 }finally{locked=false;}
}
