// Owner-only WhatsApp notices. No message to leads is sent from this module.
import {one,all,run,id,now,getSetting,audit,phone} from './db.mjs';
const TZ='America/Sao_Paulo';
export function localDay(ts=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ts));}
export function localHour(ts=new Date()){return Number(new Intl.DateTimeFormat('en-US',{timeZone:TZ,hour:'2-digit',hour12:false}).format(new Date(ts)))%24;}
// Owner's opt-in: retain activity records, but send only the daily report.
export const dailyReportOnly=()=>process.env.PROSPECTOR_OWNER_DAILY_REPORT_ONLY==='true'&&(!process.env.PROSPECTOR_TENANT_ID||process.env.PROSPECTOR_TENANT_INTERNAL==='true');
export function ownerNoticeAllowed(kind,key,at=new Date()){
 if(!dailyReportOnly())return true;
 return kind==='DAILY_REPORT'&&key==='daily:'+localDay(at)&&localHour(at)>=20;
}
export function mutePendingOwnerNotices(at=new Date()){
 if(!dailyReportOnly())return 0;
 return run("UPDATE owner_notices SET status='MUTED',updated_at=?,error='Notificações diárias apenas' WHERE status='PENDING' AND (kind<>'DAILY_REPORT' OR unique_key<>?)",now(),'daily:'+localDay(at)).changes;
}
const valid=s=>{const p=phone(s);return p&&p.startsWith('55')&&p.length>=12&&p.length<=13?p:null;};
export function targetNumber(connectedId) {
 const a=valid(getSetting('owner_phone_a','')),b=valid(getSetting('owner_phone_b',''));
 const active=valid(String(connectedId||'').split(':')[0].split('@')[0]);
 if(!active)return null;
 if(a&&a!==active&&(!b||b===active))return a;
 if(b&&b!==active&&(!a||a===active))return b;
 if(a&&b&&a!==b){if(active===a)return b;if(active===b)return a;}
 return null;
}
export function queueNotice(key,kind,message,leadId=null){
 if(!key||!message)return false;
 const status=dailyReportOnly()&&kind!=='DAILY_REPORT'?'MUTED':'PENDING';
 const result=run("INSERT OR IGNORE INTO owner_notices(id,unique_key,kind,lead_id,message,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",id(),String(key),kind,leadId,message,status,now(),now());
 return result.changes>0;
}
function localFilter(rows,key,date){return rows.filter(x=>localDay(x[key])===date);}
export function dailyReport(day=localDay()){
 const sent=localFilter(all("SELECT lead_id,updated_at FROM jobs WHERE status='SENT' AND step_index=0 AND execution_id IS NOT NULL"),'updated_at',day);
 const batchSent=one("SELECT name FROM sqlite_master WHERE type='table' AND name='prospecting_batch_items'")?
  localFilter(all("SELECT lead_id,attempt_at AS updated_at FROM prospecting_batch_items WHERE status='SENT' AND attempt_at IS NOT NULL"),'updated_at',day):[];
 const uniqueSent=new Set([...sent,...batchSent].map(x=>x.lead_id));
 const replies=localFilter(all("SELECT t.lead_id,m.at FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.direction='in'"),'at',day);
 const stageRows=localFilter(all("SELECT lead_id,at,detail FROM audit WHERE action='STAGE'"),'at',day);
 const byStage=(s)=>new Set(stageRows.filter(x=>{try{return JSON.parse(x.detail).to===s;}catch{return false;}}).map(x=>x.lead_id)).size;
 const requests=localFilter(all("SELECT lead_id,accepted_at FROM production_requests WHERE accepted_at IS NOT NULL"),'accepted_at',day);
 return {day,approached:uniqueSent.size,responded:new Set(replies.map(x=>x.lead_id)).size,
 interested:byStage('INTERESTED'),notInterested:byStage('NO_INTEREST'),
 requested:new Set(requests.map(x=>x.lead_id)).size,closed:byStage('CLOSED_WON')};
}
export function reportText(s){
 return ['📊 *Prospector Consecom — relatório diário*', '📅 '+s.day+' (Brasília)','',
 '📨 Abordagens: '+s.approached,'💬 Responderam: '+s.responded,
 '⭐ Interessados: '+s.interested,'🚫 Sem interesse: '+s.notInterested,
 '🖥️ Pediram exemplo: '+s.requested,'✅ Fecharam: '+s.closed,
 '','Os números contam leads únicos em cada métrica no dia.'].join('\n');
}
export function scheduleReport(nowDate=new Date()){
 if(!dailyReportOnly()&&!getSetting('owner_notifications_enabled',false)&&!getSetting('sales_daily_report_enabled',true))return false;
 mutePendingOwnerNotices(nowDate);
 const hour=dailyReportOnly()?20:Number(getSetting('owner_report_hour',20));
 if(localHour(nowDate)<hour)return false;
 const day=localDay(nowDate),key='daily:'+day;
 if(one('SELECT id FROM owner_notices WHERE unique_key=?',key))return false;
 return queueNotice(key,'DAILY_REPORT',reportText(dailyReport(day)));
}
export async function flushNotices(sock){
 if((!dailyReportOnly()&&!getSetting('owner_notifications_enabled',false))||!sock?.user?.id)return 0;
 mutePendingOwnerNotices();
 const number=targetNumber(sock.user.id);
 if(!number)return 0;
 let count=0;
 for(const msg of all("SELECT * FROM owner_notices WHERE status='PENDING' ORDER BY created_at LIMIT 5")){
  if(!ownerNoticeAllowed(msg.kind,msg.unique_key))continue;
  const reserved=run("UPDATE owner_notices SET status='SENDING',updated_at=? WHERE id=? AND status='PENDING'",now(),msg.id);
  if(!reserved.changes)continue;
  try{
   const ack=await sock.sendMessage(number+'@s.whatsapp.net',{text:msg.message});
   if(!ack?.key?.id)throw Error('Provedor não confirmou identificador');
   run("UPDATE owner_notices SET status='SENT',updated_at=? WHERE id=?",now(),msg.id);
   audit('OWNER_NOTICE_SENT',msg.lead_id,{kind:msg.kind});count++;
  }catch(e){
   // Could have been accepted by WhatsApp: never retry blindly.
   run("UPDATE owner_notices SET status='UNKNOWN',error=?,updated_at=? WHERE id=?",String(e.message).slice(0,280),now(),msg.id);
   audit('OWNER_NOTICE_UNKNOWN',msg.lead_id,{kind:msg.kind});
  }
 }
 return count;
}
