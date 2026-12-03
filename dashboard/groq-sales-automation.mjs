import {ownerProspectionPaused} from './prospection-pause.mjs';
import {offerAbConfig,sendOfferAb} from './consecom-offer-ab.mjs';
// Groq assistant for inbound 1:1 conversations only. Hot leads silently
// transfer to the operator; never sends an extra response on handoff.
import {db,one,all,run,id,tx,now,stage,addMessage,audit} from './db.mjs';
import {aiDraft} from './ai-groq.mjs';
import {getSetting} from './db.mjs';
import {conversationAuthorized,operatorOffer} from './operator-outreach.mjs';
import {requestPriceApproval,approvedPriceForLead} from './owner-price-approvals.mjs';
import {prospectSalesContext,priceQuestion,salesEnding} from './sales-policy.mjs';
import {detectAutomaticReply,isBaseOfferQuestion,isPortfolioFAQ,portfolioQuestion,proposalRequestWhileBusy,fixedOfferPitch,fixedOfferPriceReply,fixedOfferFollowup,safeGeneralReply} from './portfolio-offer-550.mjs';
import {introductionStatus} from './prospecting-introduction.mjs';
import {portfolioAudioSentFor} from './portfolio-pitch-audio.mjs';
import {interestedAfterProposal} from './prospector-sales-signals.mjs';
import {recordSalesOutcome} from './sales-outcomes.mjs';
import {explicitInterest,qualifyWithGroq,classifyPitchResponse} from './groq-interest-check.mjs';
import {classifyStageSeven,stageSevenEnabled} from './francisca-stage7.mjs';
import {franciscaClosingEnabled,planFranciscaTurn,closingOffer} from './francisca-commercial.mjs';
import {queueNotice,ownerNoticeAllowed,mutePendingOwnerNotices} from './notifications.mjs';
import {queueProspectorFarewell} from './prospector-farewell.mjs';
import {testModeAllowed,reviewGroqReply} from './groq-live-test-guard.mjs';
import {classifyInbound,firstGreeting,personalPhone} from './personal-concierge.mjs';
import {analyzeChatTurn,compactChatHistory,refineChatReply} from './francisca-chat-coach.mjs';
import {commercialIntent,isSpecificCommercialFollowup,memoryPrompt} from './francisca-conversation-state.mjs';
import {recallConversationMemory} from './francisca-conversation-memory.mjs';
import {approvedConsecomAnswer,extractProposalEmail} from './francisca-approved-replies.mjs';
import {classifyContact,prospectorChatEligible} from './whatsapp-roles.mjs';
import {makeFranciscaVoice} from './francisca-tts.mjs';
import {readActiveTrainingMarkdown} from './training.mjs';
import {configuredClosing} from './training-sales-extras.mjs';
import {paymentProposalForIncoming,reservePaymentProposal,paymentProposalSent,paymentDeliveryUnknown,paymentIntentStatus} from './sales-payment-flow.mjs';
import {sendVoiceMedia} from './waakg-media.mjs';
import {chooseReplyChannel,channelPreference,saveChannelPreference,reservePart,acceptPart,partsFor} from './groq-reply-channels.mjs';
import {waControlStatus,waRequest,selectedWaSession} from './waakg-control.mjs';
import {replyPacingEnabled,waitForReplyPacing} from './reply-pacing.mjs';
import {INBOUND_AUTOMATION_VERSION} from './inbound-automation.mjs';
import {isManagedSession,leadSession} from './waakg-session-registry.mjs';
db.exec("CREATE TABLE IF NOT EXISTS groq_auto_events(provider_id TEXT PRIMARY KEY,jid TEXT NOT NULL,state TEXT NOT NULL,at TEXT NOT NULL,error TEXT)");
run("UPDATE groq_auto_events SET state='UNKNOWN',error='Interrupted; verify before retry' WHERE state IN ('PROCESSING','SENDING')");
const digits=s=>String(s||'').replace(/\D/g,'');
const optedOut=s=>/\b(pare|parar|stop|sair|remover|nao me contate|não me contate|sem interesse|nao tenho interesse)\b/i.test(String(s||''));
export function ownerTarget(){const configured=digits(getSetting('sales_notification_phone','')),normalized=configured.length===11?'55'+configured:configured;if(/^55\d{10,11}$/.test(normalized))return normalized;const preferred=personalPhone();if(preferred)return preferred;const raw=digits(process.env.PROSPECTOR_HOT_LEAD_PHONE);const val=raw.length===11?'55'+raw:raw;return /^55\d{10,11}$/.test(val)?val:null;}
export function interestNotice(lead,evidence){
 const business=one('SELECT * FROM leads WHERE id=?',lead.lead_id)||lead;
 const links=[];
 if(business.instagram){const ig=String(business.instagram);if(/^https:\/\/(?:www\.)?instagram\.com\//i.test(ig))links.push('Instagram: '+ig);else if(/^[a-z0-9._]+$/i.test(ig))links.push('Instagram: https://www.instagram.com/'+ig+'/');}
 if(/^https?:\/\//i.test(business.website||''))links.push('Site: '+business.website);
 for(const row of all("SELECT identity FROM lead_origins WHERE lead_id=? AND source='maps_extension'",lead.lead_id))if(/^https:\/\/(?:www\.google\.[a-z.]+\/maps\/|maps\.google\.[a-z.]+\/|maps\.app\.goo\.gl\/)/i.test(row.identity))links.push('Maps: '+row.identity);
 return ['⭐ Interesse real no Prospector','Empresa: '+business.business,'Contato: '+(business.name||'não informado'),'Telefone: '+business.phone,...links,'Assumir conversa: https://wa.me/'+business.phone,'Mensagem do cliente: '+String(evidence||lead.body||'Intenção confirmada').trim().slice(0,2000),'Próximo passo: assumir atendimento e confirmar escopo.'].join('\n');
}
export function agentStatus(){return {enabled:process.env.AI_CONVERSATION_AUTOSEND==='true',inboundAssistantEnabled:process.env.PROSPECTOR_INBOUND_AUTOREPLY_ENABLED==='true',approvedProspectFollowup:getSetting('sales_followup_enabled',true)===true,alertOnlyEnabled:process.env.PROSPECTOR_INTEREST_ALERTS_ENABLED==='true',ownerConfigured:!!ownerTarget(),ownerLastFour:(ownerTarget()||'').slice(-4),inboundOnly:true,inboundAutomationVersion:INBOUND_AUTOMATION_VERSION,replyPacing:{enabled:replyPacingEnabled(),minSeconds:8,maxSeconds:35,typing:{enabled:replyPacingEnabled(),minSeconds:3,maxSeconds:5,scope:'prepared_customer_text_replies'}}};}
function approvedProspectFollowup(identity,jid){
 if(getSetting('sales_followup_enabled',true)!==true||identity.role!=='PROSPECT_APPROACHED')return false;
 const number=String(jid||'').split('@')[0];
 const lead=one("SELECT id FROM leads WHERE phone=?",number);
 return !!lead&&conversationAuthorized(lead.id);
}
export function queueInboundTurn({providerId,jid,sessionId}={}){
 if(ownerProspectionPaused())return false;
 if(!providerId||!/^\d{12,15}@s\.whatsapp\.net$/.test(jid||''))return false;
 const lead=one('SELECT id FROM leads WHERE phone=?',String(jid).split('@')[0]);
 const boundSession=sessionId||(lead?leadSession(lead.id):selectedWaSession());
 if(!prospectorChatEligible({jid,sessionId:boundSession}))return false;
 const identity=classifyContact({jid,sessionId:boundSession});
 const intro=lead?introductionStatus(lead.id):null;
 if(intro&&intro.stage!=='CONVERSING'&&!conversationAuthorized(lead.id))return false;
 const allowed=approvedProspectFollowup(identity,jid);
 if(!allowed&&process.env.AI_CONVERSATION_AUTOSEND!=='true'&&process.env.PROSPECTOR_INBOUND_AUTOREPLY_ENABLED!=='true'&&process.env.PROSPECTOR_INTEREST_ALERTS_ENABLED!=='true'&&!testModeAllowed(String(jid).split('@')[0]))return false;
 return run("INSERT OR IGNORE INTO groq_auto_events(provider_id,jid,state,at) VALUES(?,?,?,?)",providerId,jid,'PENDING',now()).changes>0;
}
db.exec("CREATE TABLE IF NOT EXISTS francisca_payment_followups(lead_id TEXT PRIMARY KEY,provider_id TEXT NOT NULL UNIQUE,jid TEXT NOT NULL,session_id TEXT NOT NULL,due_at TEXT NOT NULL,state TEXT NOT NULL)");
run("UPDATE francisca_payment_followups SET state='UNKNOWN' WHERE state='SENDING'");
function scheduleFranciscaPaymentFollowup(r,providerId){
 const due=new Date(Date.now()+86400000).toISOString();
 return run("INSERT OR IGNORE INTO francisca_payment_followups(lead_id,provider_id,jid,session_id,due_at,state) VALUES(?,?,?,?,?,'PENDING')",r.lead_id,providerId,r.jid,r.session_id,due).changes===1;
}
async function tickFranciscaPaymentFollowups(deps={}){
 if(!franciscaClosingEnabled()||ownerProspectionPaused())return;
 for(const row of all("SELECT * FROM francisca_payment_followups WHERE state='PENDING' AND due_at<=? ORDER BY due_at LIMIT 4",now())){
  const finish=state=>run("UPDATE francisca_payment_followups SET state=? WHERE lead_id=?",state,row.lead_id);
  const eligible=()=>{
   const t=one('SELECT id,manual_takeover FROM threads WHERE lead_id=?',row.lead_id);
   const latest=t&&one("SELECT provider_id FROM messages WHERE thread_id=? AND direction='in' ORDER BY rowid DESC LIMIT 1",t.id);
   const l=one('SELECT phone,stage FROM leads WHERE id=?',row.lead_id);
   return !!t&&!t.manual_takeover&&!!l&&l.stage==='CONVERSING'&&latest?.provider_id===row.provider_id&&
    paymentIntentStatus(row.lead_id)?.status==='AWAITING_RECEIPT'&&conversationAuthorized(row.lead_id)&&
    !one('SELECT phone FROM suppressions WHERE phone=?',l.phone)&&
    isManagedSession(row.session_id)&&leadSession(row.lead_id)===row.session_id&&
    prospectorChatEligible({jid:row.jid,sessionId:row.session_id})&&portfolioAudioSentFor(introductionStatus(row.lead_id));
  };
  if(Date.now()-Date.parse(row.due_at)>3600000||!eligible()){finish('CANCELLED');continue;}
  try{
   if(!(await (deps.status||waControlStatus)(row.session_id)).connected)continue;
   if(!eligible()||ownerProspectionPaused()){finish('CANCELLED');continue;}
   if(!run("UPDATE francisca_payment_followups SET state='SENDING' WHERE lead_id=? AND state='PENDING'",row.lead_id).changes)continue;
   const reply='Olá, tudo bem? Como vocês estão?';
   const ack=await (deps.send||waRequest)('/api/messages/'+encodeURIComponent(row.session_id)+'/'+encodeURIComponent(row.jid)+'/send',{method:'POST',data:{message:{text:reply}}});
   if(ack?.status!==true){finish('UNKNOWN');continue;}
   const t=one('SELECT id FROM threads WHERE lead_id=?',row.lead_id);
   addMessage({threadId:t.id,providerId:'francisca-followup:'+row.provider_id,direction:'out',body:reply,status:'sent'});
   finish('SENT');audit('FRANCISCA_PAYMENT_FOLLOWUP_SENT',row.lead_id,{providerId:row.provider_id});
  }catch{finish('UNKNOWN');}
 }
}
const active=new Set();
export async function handleSalesTurn(providerId,deps={}){
 if(ownerProspectionPaused())return {state:'PAUSED_BY_OWNER'};
 if(process.env.PROSPECTOR_TENANT_ID&&!readActiveTrainingMarkdown())return {state:'TRAINING_REVIEW_REQUIRED'};
 const r=one("SELECT e.*,i.body,i.state inbox_state,i.lead_id,i.session_id,l.business,l.segment,l.phone,l.stage,t.id thread_id,t.manual_takeover FROM groq_auto_events e JOIN waakg_inbox i ON i.provider_id=e.provider_id JOIN leads l ON l.id=i.lead_id JOIN threads t ON t.lead_id=l.id WHERE e.provider_id=? AND e.state='PENDING'",providerId);
 if(!r)return {state:'SKIP'};
 const replyStartedAt=(deps.replyNow||Date.now)();
 const finish=(status,error='')=>{run('UPDATE groq_auto_events SET state=?,error=? WHERE provider_id=?',status,error,providerId);return {state:status};};
 const identity=classifyContact({jid:r.jid,sessionId:r.session_id});
 const allowTest=false; // Personal, owner and sandbox messages never join automated sales replies.
 const salesFollowup=approvedProspectFollowup(identity,r.jid);
 const portfolioAllowed=(!process.env.PROSPECTOR_TENANT_ID||process.env.PROSPECTOR_TENANT_INTERNAL==='true')&&salesFollowup&&operatorOffer(r.lead_id)==='portfolio';
 const intro=introductionStatus(r.lead_id);
 const audioOffer550=portfolioAudioSentFor(intro);
 if(intro&&intro.stage!=='CONVERSING'&&!conversationAuthorized(r.lead_id))return finish('SKIPPED','INTRO_NOT_COMPLETE');
 if(!prospectorChatEligible({jid:r.jid,sessionId:r.session_id}))return finish('SKIPPED','NOT_PROSPECTOR_APPROACHED');
 if(identity.role==='OWNER'&&!allowTest)return finish('HANDOFF','OWNER_PRIVILEGED_CHANNEL');
 if(!salesFollowup&&process.env.AI_CONVERSATION_AUTOSEND!=='true'&&process.env.PROSPECTOR_INBOUND_AUTOREPLY_ENABLED!=='true'&&process.env.PROSPECTOR_INTEREST_ALERTS_ENABLED!=='true'&&!allowTest)return finish('DISABLED');
 if(!isManagedSession(r.session_id)||leadSession(r.lead_id)!==r.session_id)return finish('SKIPPED','SESSION');
 if(!allowTest&&(r.phone===ownerTarget()||r.phone===digits(process.env.GROQ_OWNER_WHATSAPP)||r.phone===personalPhone()))return finish('SKIPPED','OWNER');
 if(optedOut(r.body)||['OPT_OUT','NO_INTEREST'].includes(salesEnding(r.body))||one('SELECT phone FROM suppressions WHERE phone=?',r.phone))return finish('SKIPPED','OPTOUT_OR_REFUSAL');
 if(detectAutomaticReply(r.body))return finish('SKIPPED','AUTOMATIC_RESPONSE');
 const closer=configuredClosing();
 if(closer?.mode==='complete'&&!audioOffer550){
  if(['AWAITING_RECEIPT','RECEIPT_RECEIVED','PAYMENT_VERIFIED'].includes(paymentIntentStatus(r.lead_id)?.status))
   return finish('SKIPPED','PAYMENT_ALREADY_IN_PROGRESS');
  const plan=paymentProposalForIncoming({leadId:r.lead_id,jid:r.jid,sessionId:r.session_id,providerId,text:r.body});
  if(plan.eligible){
   if(r.manual_takeover||r.inbox_state!=='REVIEW'||one('SELECT phone FROM suppressions WHERE phone=?',r.phone))return finish('HANDOFF','NO_PERMISSION');
   const live=deps.status?await deps.status(r.session_id):await waControlStatus(r.session_id);
   if(!live.connected)return finish('REVIEW','WA_OFFLINE');
   if(!reservePaymentProposal(plan))return finish('SKIPPED','PAYMENT_DUPLICATE');
   try{
    const ack=await (deps.send||waRequest)('/api/messages/'+encodeURIComponent(r.session_id)+'/'+encodeURIComponent(r.jid)+'/send',{method:'POST',data:{message:{text:plan.offer.text}}});
    if(ack?.status!==true){paymentDeliveryUnknown(plan);return finish('UNKNOWN','PIX_SEND_NOT_CONFIRMED');}
    paymentProposalSent(plan,r.thread_id);
    return finish('SENT');
   }catch(error){paymentDeliveryUnknown(plan);return finish('UNKNOWN','PIX_SEND_UNCERTAIN');}
  }
 }

 if(identity.role!=='EXISTING_CLIENT'&&['INTERESTED','NO_INTEREST','CLOSED_WON'].includes(r.stage))return finish('SKIPPED','ALREADY_HANDOFF');
 const stale=()=>{
  const current=one('SELECT l.stage,l.phone,t.manual_takeover,i.state inbox_state,i.body FROM leads l JOIN threads t ON t.lead_id=l.id JOIN waakg_inbox i ON i.provider_id=? WHERE l.id=?',providerId,r.lead_id);
  if(!current||current.manual_takeover||current.inbox_state!=='REVIEW'||current.stage!==r.stage||current.phone!==r.phone||current.body!==r.body||leadSession(r.lead_id)!==r.session_id||!isManagedSession(r.session_id)||one('SELECT phone FROM suppressions WHERE phone=?',r.phone))return 'HANDOFF';
  if(!prospectorChatEligible({jid:r.jid,sessionId:r.session_id}))return 'HANDOFF';
  const currentIntro=introductionStatus(r.lead_id);
  if((currentIntro&&currentIntro.stage!=='CONVERSING'&&!conversationAuthorized(r.lead_id))||(salesFollowup&&!approvedProspectFollowup(identity,r.jid)))return 'HANDOFF';
  if(one('SELECT provider_id FROM waakg_inbox WHERE jid=? ORDER BY rowid DESC LIMIT 1',r.jid)?.provider_id!==providerId)return 'SUPERSEDED';
  return '';
 };
 if(stale())return finish(stale());
 run("UPDATE groq_auto_events SET state='PROCESSING' WHERE provider_id=?",providerId);
 const recentTurns=all("SELECT direction,body,at FROM messages WHERE thread_id=? ORDER BY at DESC,rowid DESC LIMIT 22",r.thread_id).reverse();
 const commercialMemory=recallConversationMemory(r.thread_id);
 const offerAlreadyExplained=commercialMemory.offerExplained||recentTurns.some(m=>m.direction==='out'&&/R\$\s*550/i.test(String(m.body||'')));
 const history=recentTurns.slice(-8).map(m=>(m.direction==='in'?'Cliente: ':'Consecom: ')+String(m.body||'').slice(0,220)).join('\n');
 // A chat is a continuous exchange. Read the real server-side thread rather
 // than asking the model to infer whether it has greeted the contact before.
 const hasOutbound=!!one("SELECT 1 FROM messages WHERE thread_id=? AND direction='out' LIMIT 1",r.thread_id);
 const dialogue=analyzeChatTurn({text:r.body,history:recentTurns,role:identity.role});
 dialogue.hasAssistantReply=hasOutbound;
 dialogue.isFirstContact=!hasOutbound;
 const buyerCommitment=identity.role==='PROSPECT_APPROACHED'&&explicitInterest(r.body);
 if(audioOffer550&&stageSevenEnabled()&&identity.role==='PROSPECT_APPROACHED'){
  const result=await (deps.classifyStageSeven||classifyStageSeven)({text:r.body,history});
  if(stale())return finish(stale());
  audit('FRANCISCA_STAGE7_CLASSIFIED',r.lead_id,{providerId,intent:result.intent,confidence:result.confidence,reason:result.reason});
  if(['interested','commitment','question'].includes(result.intent)||(result.intent==='deferred'&&franciscaClosingEnabled()&&paymentIntentStatus(r.lead_id)?.status==='AWAITING_RECEIPT')){
   if(['interested','commitment'].includes(result.intent))recordSalesOutcome({leadId:r.lead_id,status:'INTERESTED',providerId,evidence:result.evidence,source:'FRANCISCA_STAGE7',notify:false});
   if(!franciscaClosingEnabled())return finish('STAGE7_READY',result.intent==='question'?'QUESTION_AWAITING_STAGE8':'AWAITING_STAGE8');
   // Only an explicitly authorized internal prospect with the matching audio offer.
   if(!salesFollowup||!conversationAuthorized(r.lead_id))return finish('REVIEW','NO_CONVERSATION_AUTHORIZATION');
   const pending=paymentIntentStatus(r.lead_id);
   if(pending&&pending.status!=='AWAITING_RECEIPT')return finish('REVIEW','PAYMENT_STATE_'+pending.status);
   const plan=await (deps.planFranciscaTurn||planFranciscaTurn)({text:r.body,history:recentTurns.map(m=>(m.direction==='in'?'Cliente: ':'Consecom: ')+String(m.body||'').slice(0,500)).join('\n'),intent:result.intent,paymentPending:!!pending});
   if(stale()||ownerProspectionPaused())return finish(stale()||'PAUSED');
   if(plan.action==='review')return finish('REVIEW','FRANCISCA_'+plan.reason);
   if(plan.action==='followup_tomorrow'){
    if(pending?.status!=='AWAITING_RECEIPT'||!['deferred','commitment'].includes(result.intent))return finish('REVIEW','FOLLOWUP_NOT_AUTHORIZED');
    const scheduled=scheduleFranciscaPaymentFollowup(r,providerId);
    return finish(scheduled?'FOLLOWUP_SCHEDULED':'SKIPPED',scheduled?'NEXT_DAY_SAME_TIME':'FOLLOWUP_ALREADY_EXISTS');
   }
   if(result.intent==='deferred')return finish('REVIEW','DEFERRED_NO_FOLLOWUP');
   const live=await (deps.status||waControlStatus)(r.session_id);
   if(!live.connected||stale()||ownerProspectionPaused())return finish(stale()||'REVIEW','WA_OFFLINE_OR_PAUSED');
   const send=deps.send||waRequest, url='/api/messages/'+encodeURIComponent(r.session_id)+'/'+encodeURIComponent(r.jid)+'/send';
   if(['entry','full'].includes(plan.action)){
    if(result.intent!=='commitment'||paymentIntentStatus(r.lead_id))return finish('REVIEW','PAYMENT_NOT_AUTHORIZED');
    const offer=closingOffer(configuredClosing(),plan.action);
    if(!offer)return finish('REVIEW','PIX_CONFIG_NOT_VERIFIED');
    const payment={eligible:true,offer,leadId:r.lead_id,sessionId:r.session_id,jid:r.jid,providerId};
    if(!reservePaymentProposal(payment))return finish('SKIPPED','PAYMENT_DUPLICATE');
    run("UPDATE groq_auto_events SET state='SENDING' WHERE provider_id=?",providerId);
    try{
     if(stale()||ownerProspectionPaused()){paymentDeliveryUnknown(payment);return finish('REVIEW','STATE_CHANGED');}
     const ack=await send(url,{method:'POST',data:{message:{text:offer.text}}});
     if(ack?.status!==true){paymentDeliveryUnknown(payment);return finish('UNKNOWN','PIX_SEND_NOT_CONFIRMED');}
     paymentProposalSent(payment,r.thread_id);
     audit('FRANCISCA_STAGE9_PAYMENT_REQUESTED',r.lead_id,{providerId,amountCents:offer.amountCents,entryCents:offer.entryCents});
     return finish('SENT');
    }catch{paymentDeliveryUnknown(payment);return finish('UNKNOWN','PIX_SEND_UNCERTAIN');}
   }
   if(!['answer','credibility'].includes(plan.action))return finish('REVIEW','INVALID_ACTION');
   const replies=[plan.reply];
   if(plan.action==='credibility')replies.push('Site: https://www.consecom.com.br\nInstagram: https://www.instagram.com/consecombrasil/'); 
   run("UPDATE groq_auto_events SET state='SENDING' WHERE provider_id=?",providerId);
   let accepted=0;
   try{
    for(const [i,reply] of replies.entries()){
     if(stale()||ownerProspectionPaused())return finish(accepted?'PARTIAL':'HANDOFF','STATE_CHANGED');
     const ack=await send(url,{method:'POST',data:{message:{text:reply}}});
     if(ack?.status!==true)return finish(accepted?'PARTIAL':'UNKNOWN','DELIVERY_UNCONFIRMED');
     addMessage({threadId:r.thread_id,providerId:'francisca:'+providerId+':'+i,direction:'out',body:reply,status:'sent'});
     accepted++;
    }
    audit('FRANCISCA_STAGE8_NEGOTIATED',r.lead_id,{providerId,action:plan.action});
    return finish('SENT');
   }catch{return finish(accepted?'PARTIAL':'UNKNOWN','DELIVERY_UNCERTAIN');}
  }
  if(result.intent==='declined'){
   stage(r.lead_id,'NO_INTEREST','STAGE7_DECLINED');
   run("UPDATE waakg_inbox SET state='NO_INTEREST',updated_at=? WHERE provider_id=? AND state='REVIEW'",now(),providerId);
   recordSalesOutcome({leadId:r.lead_id,status:'NO_INTEREST',providerId,evidence:result.evidence,source:'FRANCISCA_STAGE7',notify:false});
   queueProspectorFarewell({leadId:r.lead_id,sessionId:r.session_id,jid:r.jid});
   return finish('DECLINED');
  }
  if(result.intent==='human'){
   run('UPDATE threads SET manual_takeover=1 WHERE id=?',r.thread_id);
   recordSalesOutcome({leadId:r.lead_id,status:'HUMAN_REVIEW',providerId,evidence:result.evidence,source:'FRANCISCA_STAGE7'});
   return finish('HANDOFF','HUMAN_REQUESTED');
  }
  if(result.intent==='deferred')return finish('REVIEW','STAGE7_DEFERRED_NO_FOLLOWUP');
  return finish('REVIEW','STAGE7_UNCERTAIN');
 }
 if(audioOffer550){
  // After Wesley's R$550 audio, only classify and hand off, politely close,
  // or leave uncertain replies for a human. Never improvise another pitch.
  const direct=interestedAfterProposal(r.body);
  const pitch=direct?{intent:'interested',reason:'DIRECT_INTEREST'}:
   await (deps.classifyPitch||classifyPitchResponse)({text:r.body,history});
  if(stale())return finish(stale());
  if(pitch.intent==='interested'){
   run('UPDATE threads SET manual_takeover=1 WHERE id=?',r.thread_id);
   stage(r.lead_id,'INTERESTED','PITCH_AUDIO_550_INTEREST');
   recordSalesOutcome({leadId:r.lead_id,status:'INTERESTED',providerId,evidence:r.body,notify:false});
   queueNotice('pitch-audio550:'+r.lead_id,'GROQ_HOT_LEAD',interestNotice(r,r.body),r.lead_id);
   return finish('HOT','AUDIO_550_CLOSING_TO_OWNER');
  }
  if(pitch.intent==='declined'){
   stage(r.lead_id,'NO_INTEREST','PITCH_AUDIO_550_DECLINED');
   run("UPDATE waakg_inbox SET state='NO_INTEREST',updated_at=? WHERE provider_id=? AND state='REVIEW'",now(),providerId);
   recordSalesOutcome({leadId:r.lead_id,status:'NO_INTEREST',providerId,evidence:r.body,notify:false});
   queueProspectorFarewell({leadId:r.lead_id,sessionId:r.session_id,jid:r.jid});
   audit('PITCH_AUDIO_550_DECLINED',r.lead_id,{providerId,reason:pitch.reason||'CLASSIFIED'});
   return finish('DECLINED');
  }
  return finish('REVIEW','AUDIO_OFFER_AWAITING_OPERATOR');
 }
 const audioPriceQuestion=audioOffer550&&/(?:quanto|pre[cç]o|valor|custa|r\$ ?550)/i.test(r.body)&&
  !/(?:parcel|pix|cart[aã]o|entrada|pagamento)/i.test(r.body);
 const intent=commercialIntent(r.body);
 const approvedReply=portfolioAllowed&&!audioOffer550?approvedConsecomAnswer(r.body):null;
 const special=isSpecificCommercialFollowup(r.body);
 const fixedOffer=portfolioAllowed&&!audioOffer550&&!buyerCommitment&&((!special&&isBaseOfferQuestion(r.body))||(isPortfolioFAQ(r.body)&&(!special||['deadline','seo'].includes(intent))));
 const strictApprovedReply=approvedReply||null; // All answers here are server-authored and Consecom-only; never use for other tenants.
 const financial=priceQuestion(r.body)&&!fixedOffer&&!approvedReply&&!audioPriceQuestion&&!buyerCommitment&&!['EXISTING_CLIENT','OWNER'].includes(identity.role);
 const approval=financial?(deps.requestPriceApproval||requestPriceApproval)({leadId:r.lead_id,providerId,question:r.body,sessionId:r.session_id}):null;
 if(financial&&!approval?.ok)return finish('REVIEW','PRICE_APPROVAL_UNAVAILABLE');
 const qualify=deps.qualify||qualifyWithGroq;
 // Existing customers and owner QA NEVER become sales opportunities from
 // their ordinary WhatsApp messages, regardless of how they phrase a request.
 const interest=financial||['EXISTING_CLIENT','OWNER'].includes(identity.role)?
  {confirmed:false,reason:'NOT_A_SALES_PROSPECT'}:await qualify({text:r.body,history});
 if(stale())return finish(stale());
 if(interest.confirmed&&closer?.mode!=='complete'){
  tx(()=>{
   if(one('SELECT manual_takeover FROM threads WHERE id=?',r.thread_id)?.manual_takeover!==1){
    stage(r.lead_id,'INTERESTED','GROQ_REAL_INTEREST');
    recordSalesOutcome({leadId:r.lead_id,status:'INTERESTED',providerId,evidence:interest.evidence||r.body,notify:false});
    run('UPDATE threads SET manual_takeover=1 WHERE id=?',r.thread_id);
    queueNotice('groq-hot:'+r.lead_id,'GROQ_HOT_LEAD',
     interestNotice(r,r.body),r.lead_id);
    audit('GROQ_INTEREST_ALERT_QUEUED',r.lead_id,{model:'groq',confidence:interest.confidence});
   }
  });
  return finish('HOT');
 }
 // An apparent commitment which the model cannot verify is left for review.
 if(closer?.mode!=='complete'&&!financial&&identity.role!=='EXISTING_CLIENT'&&identity.role!=='OWNER'&&explicitInterest(r.body)){
  if(salesFollowup){
   run('UPDATE threads SET manual_takeover=1 WHERE id=?',r.thread_id);
   recordSalesOutcome({leadId:r.lead_id,status:'HUMAN_REVIEW',providerId,evidence:'Intenção comercial precisa de confirmação: '+r.body});
  }
  return finish('REVIEW','UNCERTAIN_INTEREST');
 }
 if(!salesFollowup&&process.env.AI_CONVERSATION_AUTOSEND!=='true'&&process.env.PROSPECTOR_INBOUND_AUTOREPLY_ENABLED!=='true'&&!allowTest)return finish('REVIEW','AI_AUTOREPLY_DISABLED');
 if(r.inbox_state!=='REVIEW'||r.manual_takeover)return finish('HANDOFF');
 if(one("SELECT provider_id FROM waakg_inbox WHERE jid=? ORDER BY rowid DESC LIMIT 1",r.jid)?.provider_id!==providerId)return finish('SUPERSEDED');
 const wa=deps.status?await deps.status(r.session_id):await waControlStatus(r.session_id),session=r.session_id;
 if(stale())return finish(stale());
 if(!wa.connected||!session)return finish('REVIEW','WA_OFFLINE');
 const incoming=classifyInbound(r.body);
 if(incoming.human){
  if(salesFollowup){
   run('UPDATE threads SET manual_takeover=1 WHERE id=?',r.thread_id);
   recordSalesOutcome({leadId:r.lead_id,status:'HUMAN_REVIEW',providerId,evidence:r.body});
  }
  return finish('HANDOFF','REQUESTED_HUMAN');
 }
  // An eligible prospect must explicitly ask to hear the proposal. An
  // automated receptionist's questions never trigger the offer A/B send.
  if(portfolioAllowed&&!audioOffer550&&!buyerCommitment&&!offerAlreadyExplained&&portfolioQuestion(r.body)){
   if(stale())return finish(stale());
   // Do not send a different text pitch while the new matching recorded audio is pending.
   if(!offerAbConfig().enabled)return finish('REVIEW','OFFER_AB_AWAITING_NEW_AUDIO_AND_APPROVAL');
   const ab=await sendOfferAb({leadId:r.lead_id,jid:r.jid,sessionId:r.session_id,providerId,threadId:r.thread_id,at:new Date(),sendText:deps.send||waRequest,
    sendAudio:deps.sendRecordedOffer});
   if(ab.state==='SENT')return finish('SENT');
   if(ab.state==='UNKNOWN')return finish('UNKNOWN','OFFER_AB_DELIVERY_UNCERTAIN');
   return finish('REVIEW','OFFER_AB_'+ab.reason);
  }

 // A one-word hello never requires an external model call.
 const draft=audioPriceQuestion?{ok:true,
  draft:'A proposta especial que te enviei em áudio fica em R$ 550 para esse site de portfólio. Antes de começar, a gente alinha direitinho o escopo e o pagamento. Faz sentido pra vocês?',
  model:'APPROVED_PITCH_AUDIO_550'}:fixedOffer?{ok:true,draft:(offerAlreadyExplained||isPortfolioFAQ(r.body))?fixedOfferFollowup(r.body):portfolioQuestion(r.body)&&!/\b(?:quanto|preco|valor|custa|r\$)/i.test(r.body)?fixedOfferPitch({business:r.business,segment:r.segment}):fixedOfferPriceReply(),model:'APPROVED_PORTFOLIO_550'}:strictApprovedReply?{ok:true,draft:strictApprovedReply,model:'APPROVED_CONSECOM_FOLLOWUP'}:financial?{ok:true,draft:'Vou confirmar a proposta para o seu negócio com o responsável e já te retorno por aqui.',model:'OWNER_PRICE_APPROVAL'}:incoming.intro&&!salesFollowup&&!hasOutbound?{ok:true,draft:firstGreeting(),model:'RULE_BASED_GREETING'}:
   await (deps.draft||aiDraft)({text:r.body,audience:identity.role,dialogueState:dialogue,context:compactChatHistory(recentTurns)+'\n'+
     '\nEste é um contato recebido via WhatsApp. Você não possui permissões administrativas. '+
     'Se não estiver claro, pergunte o que a pessoa precisa. '+
     'Não afirme ser humano. Não invente disponibilidade, preço ou serviços.\n'+memoryPrompt(commercialMemory)+'\n'+
     (!process.env.PROSPECTOR_TENANT_ID&&salesFollowup?prospectSalesContext({...r,offerType:operatorOffer(r.lead_id)}):'')+'\n'+(audioOffer550?'Este contato recebeu o áudio ORIGINAL da proposta de portfólio de R$ 550. ESSA é a condição para este contato, não use outro preço, nem invente desconto, prazo ou pagamento. Caso queira contratar, o Wesley confirma escopo e pagamento.':portfolioAllowed?'Para a oferta interna, use EXATAMENTE a política aprovada: R$ 550, domínio por um ano e até 5 dias úteis após pagamento confirmado e todos os materiais; alternativas e condições só as explicitamente autorizadas. Não invente descontos, resultados ou pagamento confirmado.':approvedPriceForLead(r.lead_id)?'Uma proposta já foi aprovada e enviada nesta conversa. Não repita valores nem altere condições; dúvidas financeiras voltam ao operador.':'Nenhuma proposta aprovada. Não forneça preço, prazo ou pagamento.')});
 if(stale())return finish(stale());
 if(!draft.ok&&draft.code==='RATE_LIMITED'){
  run("UPDATE groq_auto_events SET state='PENDING',at=?,error='GROQ_RATE_LIMITED' WHERE provider_id=? AND state='PROCESSING'",new Date(Date.now()+90000).toISOString(),providerId);
  return {state:'DEFERRED',retryAfterSeconds:90};
 }
 if(!draft.ok||!draft.draft){
  if(salesFollowup)recordSalesOutcome({leadId:r.lead_id,status:'HUMAN_REVIEW',providerId,evidence:'A resposta automática não ficou disponível; conferir conversa.'});
  return finish('REVIEW','GROQ_UNAVAILABLE');
 }
 if(fixedOffer&&proposalRequestWhileBusy(r.body))draft.draft=fixedOfferPitch({business:r.business,segment:r.segment},new Date(),{busy:true});
 let replyText=refineChatReply(draft.draft,{state:dialogue,incoming:r.body});
 if(!replyText){
  audit('FRANCISCA_REPETITION_SUPPRESSED',r.lead_id,{reason:'REPEATED_OR_GREETING_ONLY',chatTurns:dialogue.turnCount});
  return finish('REVIEW','REPEATED_OR_EMPTY_REPLY');
 }
 // Only a server-authored fixed portfolio template bypasses the generic price filter.
 let review=(fixedOffer||strictApprovedReply||audioPriceQuestion)?{ok:true,code:audioPriceQuestion?'APPROVED_PITCH_AUDIO_550':'SERVER_APPROVED_CONSECOM_TEXT'}:reviewGroqReply({inbound:r.body,draft:replyText,allowAveragePrice:false});
 // If the model invented commercial terms or claimed an unperformed action,
 // replace it with deterministic, operator-safe information rather than falling silent.
 if(!review.ok&&portfolioAllowed&&['UNVERIFIED_PRICE','UNAPPROVED_TERMS','UNVERIFIED_ACTION'].includes(review.code)){
  const fallback=approvedReply||safeGeneralReply(r.body,{business:r.business,segment:r.segment});
  const verified=approvedReply?{ok:true,code:'SERVER_APPROVED_CONSECOM_FALLBACK'}:reviewGroqReply({inbound:r.body,draft:fallback,allowAveragePrice:false});
  if(verified.ok){audit('FRANCISCA_SAFE_FALLBACK',r.lead_id,{rejected:review.code});replyText=fallback;review=verified;}
 }
 if(!review.ok){
  audit('GROQ_REPLY_REJECTED',r.lead_id,{code:review.code,test:allowTest});
  if(salesFollowup)recordSalesOutcome({leadId:r.lead_id,status:'HUMAN_REVIEW',providerId,evidence:'Resposta bloqueada para revisão: '+review.code});
  return finish('REVIEW','SAFETY_'+review.code);
 }
 if(one('SELECT manual_takeover FROM threads WHERE id=?',r.thread_id)?.manual_takeover===1||one('SELECT phone FROM suppressions WHERE phone=?',r.phone))return finish('HANDOFF');
 if(one("SELECT provider_id FROM waakg_inbox WHERE jid=? ORDER BY rowid DESC LIMIT 1",r.jid)?.provider_id!==providerId)return finish('SUPERSEDED');
 const audioTable=!!one("SELECT name FROM sqlite_master WHERE type='table' AND name='inbound_audio_jobs'");
 const wasAudio=audioTable&&!!one("SELECT provider_id FROM inbound_audio_jobs WHERE provider_id=? AND state='DONE'",providerId);
 const routing=chooseReplyChannel({inbound:r.body,draft:replyText,wasAudio,isOperatorTest:allowTest,
  preferredMode:channelPreference(r.jid),
  voiceAvailable:process.env.AUDIO_RESPONSE_ENABLED==='true'&&process.env.FRANCISCA_TTS_ENABLED==='true'});
 if(routing.preference)saveChannelPreference(r.jid,routing.preference);
 // Synthesise before any transport attempt. For temporary TTS failure, retain a
 // complete written response instead of leaving the contact without a reply.
 let voiceBytes=null;
 if(routing.voice){
  try{const speech=await (deps.voice||makeFranciscaVoice)(replyText);voiceBytes=speech.bytes;
   if(!Buffer.isBuffer(voiceBytes)||voiceBytes.length<256)throw Error('INVALID_VOICE');
  }catch(e){
   audit('GROQ_VOICE_FALLBACK',r.lead_id,{reason:'SYNTHESIS_FAILED',channel:routing.mode,test:allowTest});
   routing.mode='TEXT';routing.text=true;routing.voice=false;
  }
 }
 // Recheck takeover and newer inbound after potentially slow TTS generation.
 if(one('SELECT manual_takeover FROM threads WHERE id=?',r.thread_id)?.manual_takeover===1||
    one('SELECT phone FROM suppressions WHERE phone=?',r.phone))return finish('HANDOFF');
 if(one("SELECT provider_id FROM waakg_inbox WHERE jid=? ORDER BY rowid DESC LIMIT 1",r.jid)?.provider_id!==providerId)return finish('SUPERSEDED');
 if(stale())return finish(stale());
 let typingStarted=false;
 const presence=deps.presence||waRequest;
 const presencePath='/api/chat/'+encodeURIComponent(session)+'/'+encodeURIComponent(r.jid)+'/presence';
 try{
 const current=await waitForReplyPacing({incoming:r.body,reply:replyText,startedAt:replyStartedAt,stillCurrent:()=>!stale()},
  {wait:deps.replyPause,now:deps.replyNow,jitter:deps.replyJitter,preparingMs:deps.preparingMs,
   onPreparing:routing.text?async()=>{typingStarted=true;try{await presence(presencePath,{method:'POST',data:{presence:'composing'}});}catch{audit('REPLY_PRESENCE_UNAVAILABLE',r.lead_id,{stage:'PREPARING'});}}:undefined});
 if(!current||stale())return finish(stale()||'SUPERSEDED');
 run("UPDATE groq_auto_events SET state='SENDING' WHERE provider_id=?",providerId);
 const accepted=[];
 const mark=(part)=>{acceptPart(providerId,part);accepted.push(part);
  // Record acknowledged delivery before a later transport can fail.
  addMessage({threadId:r.thread_id,providerId:'groq:'+providerId,direction:'out',body:(part==='VOICE'&&!accepted.includes('TEXT')?'[Áudio Francisca] ':'')+replyText,status:'sent'});
 };
 try{
  if(routing.text){
   if(!reservePart(providerId,'TEXT'))return finish('UNKNOWN','DUPLICATE_TEXT_ATTEMPT');
   const ack=await (deps.send||waRequest)('/api/messages/'+encodeURIComponent(session)+'/'+encodeURIComponent(r.jid)+'/send',
    {method:'POST',data:{message:{text:replyText}}});
   if(ack.status!==true)return finish('UNKNOWN','TEXT_UNCONFIRMED');
   mark('TEXT');
  }
  if(routing.voice){
   if(stale())return finish(accepted.length?'PARTIAL':stale(),'STATE_CHANGED');
   if(!reservePart(providerId,'VOICE'))return finish(accepted.length?'PARTIAL':'UNKNOWN','DUPLICATE_VOICE_ATTEMPT');
   const ack=await (deps.sendVoice||sendVoiceMedia)({jid:r.jid,session,bytes:voiceBytes});
   if(ack?.accepted!==true)return finish(accepted.length?'PARTIAL':'UNKNOWN','VOICE_UNCONFIRMED');
   mark('VOICE');
  }
  const prefix=routing.mode==='VOICE'?'[Áudio Francisca] ':
    routing.mode==='BOTH'?'[Texto + áudio Francisca] ':'';
  run('UPDATE messages SET body=? WHERE provider_id=?',prefix+replyText,'groq:'+providerId);
  recallConversationMemory(r.thread_id);
  if(portfolioAllowed&&accepted.length){
   const email=intent==='email'?extractProposalEmail(r.body):null;
   if(email)queueNotice('proposal-email:'+providerId,'SALES_REQUEST','📧 Solicitação de proposta por e-mail\nEmpresa: '+r.business+'\nContato: '+r.phone+'\nE-mail indicado: '+email+'\nA Francisca não enviou e-mail; providenciar envio.',r.lead_id);
   if(intent==='contract')queueNotice('proposal-contract:'+providerId,'SALES_REQUEST','📝 Pedido de contrato digital\nEmpresa: '+r.business+'\nContato: '+r.phone+'\nPreparar contrato e assinatura Gov.br de ambas as partes.',r.lead_id);
  }
  audit('GROQ_AUTOMATED_INBOUND_REPLY',r.lead_id,{inbound:true,testOnly:allowTest,
    replyLength:replyText.length,deliveryMode:routing.mode,channelReason:routing.reason,contactRole:identity.role,parts:accepted});
  return finish('SENT');
 }catch(e){
  // If the written part was accepted but a voice send fails, NEVER send it again.
  const result=accepted.length?'PARTIAL':'UNKNOWN';
  audit('GROQ_REPLY_DELIVERY_UNCERTAIN',r.lead_id,{deliveryMode:routing.mode,
    partsAccepted:accepted,partsLedger:partsFor(providerId),result});
  return finish(result,'TRANSPORT_UNCERTAIN');
 }
 }finally{
  if(typingStarted)try{await presence(presencePath,{method:'POST',data:{presence:'paused'}});}catch{}
 }
}
let workerBusy=false;
export async function tickSalesAgent(deps={}){
 if(workerBusy)return {status:'BUSY'};
 workerBusy=true;
 try{
  const queue=all("SELECT provider_id,jid FROM groq_auto_events WHERE state='PENDING' AND at<=? ORDER BY at LIMIT 12",now());
  const candidates=queue.filter(x=>!active.has(x.jid)).slice(0,4);
  for(const row of candidates)active.add(row.jid);
  const outcomes=await Promise.all(candidates.map(x=>handleSalesTurn(x.provider_id,deps).catch(()=>({state:'ERROR'})).finally(()=>active.delete(x.jid))));
  await tickFranciscaPaymentFollowups(deps);
  return {status:'OK',processed:outcomes.length,states:outcomes.map(x=>x.state)};
 }finally{workerBusy=false;}
}
let notifying=false;
export async function flushInterestAlerts(deps={}){
 mutePendingOwnerNotices();
 const target=ownerTarget();if(notifying||!one("SELECT id FROM owner_notices WHERE kind IN ('GROQ_HOT_LEAD','SALES_OUTCOME','DAILY_REPORT','PAYMENT_RECEIPT','SALES_REQUEST','PITCH_DELIVERY_ISSUE') AND status='PENDING' LIMIT 1"))return 0;
 notifying=true;
 try{
  const wa=deps.status?await deps.status():await waControlStatus(),session=selectedWaSession()||wa.sessionId;
  if(!wa.connected||!session)return 0;
  let delivered=0;
  for(const entry of all("SELECT * FROM owner_notices WHERE kind IN ('GROQ_HOT_LEAD','SALES_OUTCOME','DAILY_REPORT','PAYMENT_RECEIPT','SALES_REQUEST','PITCH_DELIVERY_ISSUE') AND status='PENDING' ORDER BY created_at LIMIT 5")){
   if(!ownerNoticeAllowed(entry.kind,entry.unique_key))continue;
   const toGroup=entry.kind==='GROQ_HOT_LEAD';
   const group=String(process.env.PROSPECTOR_GROUP_IMPORT_JID||'').trim();
   if(toGroup){
    // Never send private prospect data to an unverified group or a personal fallback.
    if(!/^\d{8,30}@g\.us$/.test(group))continue;
    if(one('SELECT stage FROM leads WHERE id=?',entry.lead_id)?.stage!=='INTERESTED')continue;
    try{
     const lookup=await (deps.groupInfo||waRequest)('/api/groups/'+encodeURIComponent(session)+'/'+encodeURIComponent(group));
     const info=lookup?.data?.group||lookup?.data||lookup;
     if(info?.subject!=='Meu Prospector'||String(info?.jid||info?.id||'')!==group)continue;
    }catch{continue;}
   }else if(!target)continue;
   if(!run("UPDATE owner_notices SET status='SENDING',updated_at=? WHERE id=? AND status='PENDING'",now(),entry.id).changes)continue;
   try{
    const send=deps.send||waRequest;
    const recipient=toGroup?group:target+'@s.whatsapp.net';
    const ack=await send('/api/messages/'+encodeURIComponent(session)+'/'+encodeURIComponent(recipient)+'/send',{method:'POST',data:{message:{text:entry.message}}});
    if(ack.status!==true)throw Error('UNCONFIRMED');
    run("UPDATE owner_notices SET status='SENT',updated_at=? WHERE id=?",now(),entry.id);
    audit('GROQ_HOT_LEAD_ALERT_SENT',entry.lead_id,{owner:true,group:toGroup});delivered++;
   }catch{run("UPDATE owner_notices SET status='UNKNOWN',updated_at=?,error=? WHERE id=?",now(),'Unknown delivery, do not automatically retry',entry.id);}
  }
  return delivered;
 }finally{notifying=false;}
}
