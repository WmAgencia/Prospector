// Quick actions reuse the normal verified proposal workers and their durable
// receipt ledger. A click never bypasses permission, routing or duplicate checks.
import {one,all,audit} from './db.mjs';
import {prospectorChatVisible} from './whatsapp-roles.mjs';
import {leadSession,isManagedSession,managedSessions} from './waakg-session-registry.mjs';
import {contactProfile} from './waakg-conversations.mjs';
import {pitchDeliveryReceipt,recoverVerifiedUnattemptedPitch} from './pitch-delivery-verification.mjs';
import {introductionStatus,tickIntroductions,tickPitchFollowup,PITCH_PREVIEW_TEXT} from './prospecting-introduction.mjs';
import {portfolioPitchAudioHealth} from './portfolio-pitch-audio.mjs';
import {ownerProspectionPaused} from './prospection-pause.mjs';
import {conversationAuthorized} from './operator-outreach.mjs';

export function registeredMapsLink(origins){
 for(const o of origins){
  const values=[o.identity];
  try{const d=JSON.parse(o.details||'{}');values.push(d.mapsUrl,d.googleMapsUri,d.maps_id,d.maps_url);}catch{}
  for(const value of values){
   if(typeof value!=='string')continue;
   try{const u=new URL(value);if(u.protocol==='https:'&&((/^www\.google\.(?:com(?:\.br)?|[a-z]{2})$/.test(u.hostname)&&u.pathname.startsWith('/maps'))||u.hostname==='maps.google.com'||u.hostname==='maps.app.goo.gl'))return u.href;}catch{}
  }
  if(/^google[_ -]?places?$/i.test(o.source||'')&&/^[A-Za-z0-9_-]{10,200}$/.test(o.identity||''))
   return 'https://www.google.com/maps/search/?api=1&query=Google+Maps&query_place_id='+encodeURIComponent(o.identity);
 }
 return null;
}
export function resolveConversationLead(chatId){
 const key=String(chatId||'');
 let l=null;
 if(/^wa:\d{10,15}@s\.whatsapp\.net$/.test(key))l=one('SELECT * FROM leads WHERE phone=?',key.slice(3).split('@')[0]);
 else if(/^[a-f0-9-]{36}$/i.test(key))l=one('SELECT l.* FROM leads l JOIN threads t ON t.lead_id=l.id WHERE t.id=?',key);
 if(!l?.phone)return null;
 const session=leadSession(l.id);
 if(!isManagedSession(session)||!prospectorChatVisible({jid:l.phone+'@s.whatsapp.net',sessionId:session}))return null;
 return {lead:l,session};
}
export function quickPitchStates({intro,audio,video,eligible,ready}){
 const confirmed=['SENT','DELIVERED','READ'];
 const state=r=>r?confirmed.includes(r.status)?'CONFIRMED':r.status==='ACCEPTED'?'ACCEPTED':r.status==='SENDING'?'SENDING':r.status==='UNKNOWN'?'UNKNOWN':'REVIEW':null;
 const as=state(audio)||(intro?.stage==='VOICE_WAITING'?'QUEUED':intro?.stage==='SENT'?'PENDING':'REVIEW');
 const vs=state(video)||(intro?.followup_status==='WAITING'?'QUEUED':['SENT','UNKNOWN','CANCELLED','SENDING'].includes(intro?.followup_status)?'REVIEW':'PENDING');
 return {audio:{state:as,canSend:!!(eligible&&ready&&!audio&&['SENT','VOICE_WAITING'].includes(intro?.stage))},
 video:{state:vs,canSend:!!(eligible&&ready&&!video&&intro?.stage==='VOICE_SENT'&&intro.followup_status==='WAITING'&&confirmed.includes(audio?.status))}};
}
export function conversationPanel(chatId){
 const resolved=resolveConversationLead(chatId);if(!resolved)throw Error('Conversa não encontrada neste espaço.');
 const {lead:l,session}=resolved,profile=contactProfile(l.id),p=introductionStatus(l.id);
 const audio=p?pitchDeliveryReceipt(l.id,p.greeting_id,'AUDIO'):null,video=p?pitchDeliveryReceipt(l.id,p.greeting_id,'VIDEO'):null;
 const ready=portfolioPitchAudioHealth().ready===true;
 const eligible=!!(p&&p.session_id===session&&p.phone===l.phone&&!ownerProspectionPaused()&&!['NO_INTEREST','INTERESTED','CLOSED_WON'].includes(l.stage)&&!one('SELECT 1 FROM suppressions WHERE phone=?',l.phone)&&conversationAuthorized(l.id)&&!one('SELECT 1 FROM threads WHERE lead_id=? AND manual_takeover=1',l.id));
 const origins=all('SELECT source,identity,details FROM lead_origins WHERE lead_id=? ORDER BY at DESC',l.id);
 return {chatId,leadId:l.id,contact:{name:profile.customName||profile.whatsappName||l.name||null,business:l.business,phone:l.phone,segment:l.segment,city:l.city,source:l.source,origins:[...new Set(origins.map(o=>o.source))],mapsUrl:registeredMapsLink(origins),sessionLabel:managedSessions().find(x=>x.session_id===session)?.label||'WhatsApp'},
  pitch:{ready,caption:ready?PITCH_PREVIEW_TEXT:'',...quickPitchStates({intro:p,audio,video,eligible,ready})}};
}
export async function requestQuickPitch({chatId,kind}={}){
 if(!['audio','video'].includes(kind))throw Error('Selecione áudio ou vídeo.');
 const panel=conversationPanel(chatId),resolved=resolveConversationLead(chatId);
 if(!panel.pitch[kind].canSend)throw Error('Envio indisponível: confira autorização, histórico e confirmação da mídia anterior.');
 const p=introductionStatus(resolved.lead.id);
 if(kind==='audio'&&p.stage==='SENT'){
  const result=await recoverVerifiedUnattemptedPitch({phone:resolved.lead.phone,limit:1});
  if(!result.queued)throw Error('Não foi possível confirmar o aceite e a ausência de envio anterior. Nenhuma mídia foi reenviada.');
 }
 audit('OPERATOR_QUICK_PITCH_REQUEST',resolved.lead.id,{kind,session:p.session_id});
 // Restrict the worker to the selected contact. Keep the existing due time
 // and confirmation sequence; if busy, the persistent queue handles it.
 const result=kind==='audio'?await tickIntroductions({targetLeadId:resolved.lead.id}):await tickPitchFollowup({targetLeadId:resolved.lead.id});
 return {ok:true,state:result.state,panel:conversationPanel(chatId)};
}
