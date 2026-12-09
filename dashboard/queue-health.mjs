// Diagnóstico da fila, sem PII, sem executar nem reenviar mensagens.
// Nunca reprocessar UNKNOWN ou SENDING: o provedor pode ter aceitado o envio.
import {all,one,run,audit,now,getSetting} from './db.mjs';
import {initialBudget,hourSP,radarSnapshot} from './radar.mjs';
import {automaticCandidateSql,outreachQueueSnapshot} from './outreach-queue.mjs';
import {insideApproachWindow} from './outreach-window.mjs';
import {coldFirstApproachEnabled,autonomousReadyCount,approachQueueStatus} from './prospecting-queue.mjs';

export const INITIAL_PENDING_MAX_AGE_MINUTES=8;
export function queueHealth({at=new Date(),waStatus='DISCONNECTED',busy=false,senderReady=true,senderReason=null}={}){
 const b=initialBudget(at),hour=hourSP(at);
 // Modern outreach uses prospecting_batch_items, not legacy workflow jobs.
 const approach=approachQueueStatus();
 const approachStates=Object.fromEntries(all("SELECT status,COUNT(*) n FROM prospecting_batch_items WHERE attempt_at IS NOT NULL AND date(attempt_at,'-3 hours')=date(?,'-3 hours') GROUP BY status",at.toISOString()).map(x=>[x.status,x.n]));
 const approachAccepted=approachStates.SENT||0;
 const approachUnknown=approachStates.UNKNOWN||0;
 const approachSending=approachStates.SENDING||0;
 const selected=String(getSetting('autonomous_campaign_id','')||'');
 const campaign=selected?one('SELECT id,name,enabled FROM workflows WHERE id=?',selected):null;
 const jobStates=Object.fromEntries(all('SELECT status,COUNT(*) n FROM jobs GROUP BY status').map(x=>[x.status,x.n]));
 const initial=all("SELECT j.id,j.status,j.created_at,j.updated_at,j.execution_id,e.state AS execution_state,t.manual_takeover FROM jobs j LEFT JOIN executions e ON e.id=j.execution_id LEFT JOIN threads t ON t.lead_id=j.lead_id WHERE j.execution_id IS NOT NULL AND j.step_index=0 AND j.status IN ('PENDING','SENDING','UNKNOWN') ORDER BY j.created_at ASC LIMIT 100");
 const pending=initial.filter(x=>x.status==='PENDING'||x.status==='SENDING');
 const firstPending=pending[0]||null;
 const pendingAge=firstPending?Math.max(0,Math.floor((at.getTime()-(Date.parse(firstPending.created_at)||at.getTime()))/60000)):null;
 let eligible=one(automaticCandidateSql());
 const inventory=one(`SELECT COUNT(*) AS total,
 COALESCE(SUM(CASE WHEN l.stage='DISCOVERED' THEN 1 ELSE 0 END),0) AS discovered,
 COALESCE(SUM(CASE WHEN l.stage='DISCOVERED' AND l.phone IS NOT NULL THEN 1 ELSE 0 END),0) AS discoveredWithPhone,
 COALESCE(SUM(CASE WHEN l.stage='DISCOVERED' AND l.phone IS NULL THEN 1 ELSE 0 END),0) AS discoveredWithoutPhone,
 COALESCE(SUM(CASE WHEN l.stage='DISCOVERED' AND (EXISTS (SELECT 1 FROM initial_contacts ic WHERE ic.phone=l.phone OR ic.lead_id=l.id) OR EXISTS (SELECT 1 FROM executions e WHERE e.lead_id=l.id)) THEN 1 ELSE 0 END),0) AS alreadyAttempted,
 COALESCE(SUM(CASE WHEN l.stage='DISCOVERED' AND l.phone IS NOT NULL AND EXISTS (SELECT 1 FROM suppressions s WHERE s.phone=l.phone) THEN 1 ELSE 0 END),0) AS suppressed,
 COALESCE(SUM(CASE WHEN l.stage='CONTACTED' THEN 1 ELSE 0 END),0) AS contacted,
 COALESCE(SUM(CASE WHEN l.stage='REPLIED' THEN 1 ELSE 0 END),0) AS replied,
 COALESCE(SUM(CASE WHEN l.stage='INTERESTED' THEN 1 ELSE 0 END),0) AS interested
 FROM leads l`);
 let invitationQueue=outreachQueueSnapshot();
 const discovery=radarSnapshot(at);
 const autonomous=getSetting('autonomous_outreach_enabled',false)===true;
 if(autonomous){
  // Always use the SAME eligibility gate as the real autonomous sender.
  // Previously cold-first=false reported invitation-ready leads as READY even
  // though eligibleLead() rejected all of them for missing documented consent.
  const queue=approachQueueStatus(),ready=autonomousReadyCount(at)+queue.waiting;
  const requiresConsent=queue.requiresDocumentedOptIn;
  invitationQueue={
   total:invitationQueue.total,ready,
   awaitingConsent:requiresConsent?Math.max(invitationQueue.awaitingConsent,invitationQueue.ready-ready):0,
   missingWhatsapp:invitationQueue.missingWhatsapp,suppressed:invitationQueue.suppressed,
   coldFirstApproachEnabled:coldFirstApproachEnabled(),
   requiresDocumentedOptIn:requiresConsent,
   queuedInDurableBatch:queue.waiting
  };
  eligible=ready>0;
 }
 const unknownErrors=all("SELECT error FROM jobs WHERE execution_id IS NOT NULL AND step_index=0 AND status='UNKNOWN' ORDER BY updated_at DESC LIMIT 30");
 const uncertainReasons={timeout:0,processInterrupted:0,providerError:0,other:0};
 for(const record of unknownErrors){
  const m=String(record.error||'');
  if(/excedeu|timeout|timed out/i.test(m))uncertainReasons.timeout++;
  else if(/interrompido|reinic/i.test(m))uncertainReasons.processInterrupted++;
  else if(/whatsapp|socket|session|network|connection|connect|provider/i.test(m))uncertainReasons.providerError++;
  else uncertainReasons.other++;
 }
 const last=one("SELECT MAX(updated_at) at FROM jobs WHERE execution_id IS NOT NULL AND step_index=0 AND status='SENT'");
 const latestApproach=one("SELECT MAX(attempt_at) at FROM prospecting_batch_items WHERE status='SENT' AND attempt_at<=?",at.toISOString());
 const lastConfirmedInitialAt=[last?.at,latestApproach?.at].filter(Boolean).sort().at(-1)||null;
 const lastConfirmedMinutes=lastConfirmedInitialAt?Math.max(0,Math.floor((at.getTime()-Date.parse(lastConfirmedInitialAt))/60000)):null;
 let reason='READY';
 if(getSetting('paused',true))reason='PAUSED';
 else if(waStatus!=='CONNECTED')reason='WHATSAPP_OFFLINE';
 else if(!senderReady)reason=['NO_VERIFIED_SENDER','AMBIGUOUS_SENDER_IDENTITY','PER_SENDER_DAILY_LIMIT'].includes(senderReason)?senderReason:'SESSION_COOLDOWN';
 else if(autonomous){
  if(!insideApproachWindow(at))reason='OUTSIDE_WINDOW';
  else if(invitationQueue.ready===0)reason=invitationQueue.awaitingConsent>0?'AWAITING_CONSENT':'NO_ELIGIBLE_LEADS';
 }
 else if(!getSetting('auto_initial',false))reason='AUTOMATION_DISABLED';
 else if(!campaign||!campaign.enabled)reason='NO_ACTIVE_CAMPAIGN';
 else if(hour<b.start||hour>=b.end)reason='OUTSIDE_WINDOW';
 else if(b.counted>=b.limit)reason='DAILY_CAP_REACHED';
 else if(b.nextAt&&Date.parse(b.nextAt)>at.getTime())reason='WAITING_CADENCE';
 else if(firstPending)reason='INITIAL_JOB_PENDING';
 else if(!eligible)reason='NO_ELIGIBLE_LEADS';
 else if(busy)reason='WORKER_BUSY';
 const dormant=reason==='INITIAL_JOB_PENDING'&&pendingAge>=INITIAL_PENDING_MAX_AGE_MINUTES;
 const invalidPending=initial.filter(x=>x.status==='PENDING'&&(x.execution_state!=='SENDING'||x.manual_takeover===1));
 return {
  at:at.toISOString(),reason,autonomousMode:autonomous,alert:reason==='WHATSAPP_OFFLINE'?'WHATSAPP_RECONNECTION_REQUIRED':dormant?'STALE_INITIAL_PENDING':null,
  allowedNow:reason==='READY',campaignSelected:!!campaign?.enabled,waConnected:waStatus==='CONNECTED',
  paused:getSetting('paused',true),autoInitial:getSetting('auto_initial',false),
  initialToday:{sent:b.confirmed+approachAccepted,uncertain:b.uncertain+approachUnknown,inFlight:b.sending+approachSending,
   counted:autonomous?approach.dailyBudget.counted:b.counted,limit:autonomous?approach.dailyBudget.limit:b.limit,
   nextAt:autonomous?approach.nextEarliestAt:b.nextAt,interpretation:'GATEWAY_ACCEPTED_NOT_DELIVERED'},
  approachToday:{accepted:approachAccepted,unknown:approachUnknown,sending:approachSending,
   counted:approach.dailyBudget.counted,limit:approach.dailyBudget.limit,queued:approach.waiting,
   deliveryMustBeVerified:true},
  eligibleWaiting:!!eligible,initialPending:pending.length,oldestPendingMinutes:pendingAge,
  invalidPending:invalidPending.length,unknownInitial:initial.filter(x=>x.status==='UNKNOWN').length,
  lastConfirmedInitialAt,lastConfirmedMinutes,
  jobs:jobStates,inventory,queue:{total:invitationQueue.total,ready:invitationQueue.ready,awaitingConsent:invitationQueue.awaitingConsent,noWhatsapp:invitationQueue.missingWhatsapp,suppressed:invitationQueue.suppressed},
  discovery:{foundToday:discovery.foundToday,target:discovery.discoveryTarget,reason:discovery.discoveryReason,searchesToday:discovery.searchesToday,lastSearchStatus:discovery.lastSearch?.status||null},uncertainReasons,
  decryptionNote:'Erros de descriptografia não autorizam reenvio automático nem recriação da sessão'
 };
}
// Somente jobs definitivamente impossíveis de entregar pelo fluxo corrente
// são encerrados. PENDING válido, SENDING e UNKNOWN permanecem inalterados.
export function reconcileOrphanPending({at=new Date()}={}){
 const cutoff=new Date(at.getTime()-INITIAL_PENDING_MAX_AGE_MINUTES*60000).toISOString();
 const stale=all("SELECT j.id,j.lead_id,j.execution_id,e.state AS execution_state,t.manual_takeover FROM jobs j LEFT JOIN executions e ON e.id=j.execution_id LEFT JOIN threads t ON t.lead_id=j.lead_id WHERE j.status='PENDING' AND j.execution_id IS NOT NULL AND j.updated_at<? LIMIT 100",cutoff);
 let repaired=0;
 for(const j of stale){
  if(j.execution_state==='SENDING'&&!j.manual_takeover)continue;
  const reason=j.manual_takeover?'HUMAN_TAKEOVER':j.execution_state||'MISSING_EXECUTION';
  const update=run("UPDATE jobs SET status='CANCELLED',error=?,updated_at=? WHERE id=? AND status='PENDING'",'Fluxo inválido: '+reason,now(),j.id);
  if(update.changes){
   audit('ORPHAN_PENDING_CANCELLED',j.lead_id,{jobId:j.id,reason});
   repaired++;
  }
 }
 return {examined:stale.length,repaired};
}
