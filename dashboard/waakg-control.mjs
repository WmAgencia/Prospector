// Private WA-AKG control-plane for the Prospector dashboard.
// All credentials remain in Railway variables; no admin tokens sent to the browser.
import {getSetting,setSetting,all} from "./db.mjs";
import {balancedApproachMode} from './approach-cadence.mjs';
import {randomUUID} from 'node:crypto';
import {managedSessions,isManagedSession,registerSession,nextConnectedSession,rotationCursor} from './waakg-session-registry.mjs';
import {sessionOutreachBudget} from './session-outreach-budget.mjs';
import {registerApiOutboundIntent} from './waakg-outbound-intents.mjs';
const base="https://wa-akg-production-f9f0.up.railway.app";
const sessionKey="waakg_primary_session_id";
let cachedKey="",pendingKey=null;
const safeId=v=>/^[a-zA-Z0-9_-]{3,70}$/.test(String(v||""));
export function selectedWaSession(){const s=process.env.WA_AKG_SESSION_ID||getSetting(sessionKey,"");return safeId(s)?s:"";}
function errorFrom(res,data){
 const detail=String(data?.message||data?.error||"indisponível").slice(0,110);
 return Error("WA-AKG HTTP "+res.status+": "+detail);
}
async function loginAndKey(){
 const email=process.env.WA_AKG_ADMIN_EMAIL||"";
 const password=process.env.WA_AKG_ADMIN_PASSWORD||"";
 if(!email.includes("@")||password.length<12)throw Error("Credenciais internas do WA-AKG não configuradas no Railway");
 const csrfRes=await fetch(base+"/api/auth/csrf",{headers:{Accept:"application/json"},signal:AbortSignal.timeout(8500)});
 if(!csrfRes.ok)throw Error("WA-AKG indisponível durante autenticação");
 const csrf=await csrfRes.json();
 const cookies=new Map();
 function harvest(res){for(const v of (res.headers.getSetCookie?.()||[])){const pair=v.split(";")[0];const at=pair.indexOf("=");if(at>0)cookies.set(pair.slice(0,at),pair.slice(at+1));}}
 function header(){return [...cookies.entries()].map(([k,v])=>k+"="+v).join("; ");}
 harvest(csrfRes);
 const res=await fetch(base+"/api/auth/callback/credentials",{
  method:"POST",redirect:"manual",
  headers:{"Content-Type":"application/x-www-form-urlencoded","Cookie":header(),"Origin":base},
  body:new URLSearchParams({email,password,csrfToken:csrf.csrfToken||"",callbackUrl:base+"/dashboard",json:"true"}),
  signal:AbortSignal.timeout(12000)
 });
 harvest(res);
 const redirect=res.headers.get("location")||"";
 if(res.status>=400||/error=|\/error\b/i.test(redirect))throw Error("Credenciais administrativas do WA-AKG foram rejeitadas");
 const apiRes=await fetch(base+"/api/user/api-key",{headers:{"Cookie":header(),Accept:"application/json"},signal:AbortSignal.timeout(9500)});
 if(!apiRes.ok)throw Error("Login WA-AKG não gerou sessão autenticada (HTTP "+apiRes.status+")");
 const api=await apiRes.json();
 let key=api?.data?.apiKey||"";
 if(!key){
  const generated=await fetch(base+"/api/user/api-key",{method:"POST",headers:{"Cookie":header(),"Origin":base,"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(9000)});
  const out=await generated.json().catch(()=>({}));
  if(!generated.ok||!out?.data?.apiKey)throw Error("WA-AKG não permitiu criar chave de integração");
  key=out.data.apiKey;
 }
 if(!/^wag_[A-Za-z0-9_-]{20,}$/.test(key))throw Error("WA-AKG retornou credencial inválida");
 return key;
}
export async function getGatewayApiKey(){
 if(process.env.WA_AKG_API_KEY)return process.env.WA_AKG_API_KEY;
 if(cachedKey)return cachedKey;
 if(!pendingKey)pendingKey=loginAndKey().then(x=>(cachedKey=x,x)).finally(()=>pendingKey=null);
 return pendingKey;
}
export async function waRequest(path,{method="GET",data}={}){
 if(!path.startsWith("/api/")||path.includes(".."))throw Error("Rota interna inválida");
 if(process.env.PROSPECTOR_TENANT_ID){
  const parts=path.split('/').map(decodeURIComponent);
  if(path==='/api/sessions'&&method==='POST'){
   if(!String(data?.sessionId||'').startsWith('prospector-'))throw Error('Sessão inválida');
  }else if(path!=='/api/sessions'&&!isManagedSession(parts[3]))throw Error('Canal não pertence a esta conta');
 }
 const apiKey=await getGatewayApiKey();
 async function send(k){
  // Mark a Prospector API call before the gateway can echo message.sent.
  const parts=path.split('/');
  if(method==='POST'&&parts[1]==='api'&&parts[2]==='messages'&&parts[5]==='send'&&typeof data?.message?.text==='string')
   registerApiOutboundIntent({session:decodeURIComponent(parts[3]),jid:decodeURIComponent(parts[4]),type:'TEXT',text:data.message.text});
  const res=await fetch(base+path,{method,headers:{"X-API-Key":k,"Accept":"application/json",...(data!==undefined?{"Content-Type":"application/json"}:{})},body:data!==undefined?JSON.stringify(data):undefined,signal:AbortSignal.timeout(14000)});
  const json=await res.json().catch(()=>({}));
  return {res,json};
 }
 let result=await send(apiKey);
 if(result.res.status===401&&!process.env.WA_AKG_API_KEY){cachedKey="";result=await send(await getGatewayApiKey());}
 if(!result.res.ok||result.json.status===false)throw errorFrom(result.res,result.json);
 if(process.env.PROSPECTOR_TENANT_ID&&path==='/api/sessions'&&method==='GET')return {...result.json,data:(result.json.data||[]).filter(x=>isManagedSession(x.sessionId))};
 return result.json;
}
export async function waControlStatus(requestedSession,listedSessions){
 const sessionId=requestedSession||selectedWaSession();
 if(requestedSession&&!isManagedSession(requestedSession))return {ok:false,connected:false,status:'UNAUTHORIZED_SESSION'};
 try{
  const data=Array.isArray(listedSessions)?{data:listedSessions}:await waRequest("/api/sessions");
  const arr=Array.isArray(data.data)?data.data:[];
  const target=(sessionId?arr.find(x=>x.sessionId===sessionId):!process.env.PROSPECTOR_TENANT_ID?arr.find(x=>x.sessionId==="consecom-principal"):null)||null;
  if(target&&!sessionId)setSetting(sessionKey,target.sessionId);
  const picked=target?.sessionId||sessionId;
  if(!target)return {ok:true,connected:false,status:"DISCONNECTED",sessionId:picked,hasSession:false,totalSessions:arr.length,qrAvailable:false};
  // The session LIST is backed by persisted DB state; it can keep saying
  // CONNECTED after the actual WA-AKG socket disappears. Confirm a live
  // instance and its authenticated identity before reporting online.
  const detail=await waRequest("/api/sessions/"+encodeURIComponent(picked));
  const live=detail?.data||{};
  const status=String(live.status||target.status||"DISCONNECTED");
  const connected=status==="CONNECTED"&&live.hasInstance===true&&Boolean(live.me?.id||live.me?.jid);
  const transportStale=status==="CONNECTED"&&!connected;
  const liveNumber=String(live.me?.id||live.me?.jid||'').split('@')[0].split(':')[0].replace(/\D/g,'');
  return {ok:true,connected,status:transportStale?"DISCONNECTED":status,
   transportStale,sessionId:picked,numberSuffix:liveNumber.slice(-4),number:connected&&/^\d{10,15}$/.test(liveNumber)?liveNumber:null,hasSession:true,totalSessions:arr.length,qrAvailable:!connected};
 }catch(e){return {ok:false,connected:false,status:"ERROR",message:String(e.message).slice(0,180),sessionId,hasSession:!!sessionId};}
}
export async function waConnect(requestedSession){
 let state=await waControlStatus(requestedSession);
 if(!state.ok)throw Error(state.message);
 let sessionId=state.sessionId;
 if(!sessionId){
  const created=await waRequest("/api/sessions",{method:"POST",data:{name:process.env.PROSPECTOR_TENANT_NAME||"Consecom Principal",sessionId:process.env.PROSPECTOR_TENANT_ID?'prospector-'+randomUUID():"consecom-principal"}});
  sessionId=created.data?.sessionId||"";
  if(!safeId(sessionId))throw Error("WA-AKG não criou uma sessão válida");
  setSetting(sessionKey,sessionId);
 }
 if(process.env.PROSPECTOR_TENANT_ID||requestedSession&&requestedSession!==selectedWaSession()){
  // New gateway sessions enable their own bot by default. Keep all customer
  // automation in Prospector so the gateway cannot answer in parallel.
  const config=await waRequest('/api/sessions/'+encodeURIComponent(sessionId)+'/bot-config',{method:'POST',data:{botMode:'SPECIFIC',botAllowedJids:[],autoReplyMode:'SPECIFIC',autoReplyAllowedJids:[],welcomeMessage:null,enableSticker:false,enableVideoSticker:false,enablePing:false,enableUptime:false}});
  if(config.data?.botMode!=='SPECIFIC'||config.data?.autoReplyMode!=='SPECIFIC'||!Array.isArray(config.data?.botAllowedJids)||config.data.botAllowedJids.length||!Array.isArray(config.data?.autoReplyAllowedJids)||config.data.autoReplyAllowedJids.length)throw Error('O gateway não confirmou a exclusividade do atendimento pelo Prospector');
 }
 if(state.transportStale){
  // WA-AKG still has a stale CONNECTED instance, but no authenticated user:
  // /start is a no-op in that state. Restart the socket before requesting QR.
  await waRequest("/api/sessions/"+encodeURIComponent(sessionId)+"/restart",{method:"POST",data:{}});
 }else if(!state.connected&&!["SCAN_QR","CONNECTING","INITIALIZING"].includes(state.status)){
  await waRequest("/api/sessions/"+encodeURIComponent(sessionId)+"/start",{method:"POST",data:{}});
 }
 // Configure webhook once, without exposing the shared secret to the browser.
 const destination="https://prospector-operacional-production.up.railway.app/api/wa-akg/webhook"+(process.env.PROSPECTOR_TENANT_ID?'?tenant='+encodeURIComponent(process.env.PROSPECTOR_TENANT_ID):'');
 const hookSecret=process.env.WA_AKG_WEBHOOK_SECRET||"";
 if(hookSecret.length>=40){
  const hooks=await waRequest("/api/webhooks/"+encodeURIComponent(sessionId));
  const existing=(hooks.data||[]).some(x=>x.url===destination&&x.isActive!==false);
  if(!existing)await waRequest("/api/webhooks/"+encodeURIComponent(sessionId),{method:"POST",data:{name:"Consecom Prospector",url:destination,secret:hookSecret,events:["message.received","message.sent","message.status","connection.update"]}});
 }
 return {ok:true,sessionId,connected:state.connected,message:state.connected?"WhatsApp conectado":"Sessão iniciada. Escaneie o QR Code."};
}
export async function waGetQR(requestedSession){
 const status=await waControlStatus(requestedSession);
 if(!status.ok||!status.sessionId)return {status:status.status,connected:false,message:status.message||"Clique em Conectar para iniciar a sessão",qr:null};
 if(status.connected)return {status:"CONNECTED",connected:true,qr:null};
 try{
  const res=await waRequest("/api/sessions/"+encodeURIComponent(status.sessionId)+"/qr");
  const qr=typeof res.base64==="string"&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(res.base64)&&res.base64.length<250000?res.base64:null;
  return {status:status.status,connected:false,qr,message:qr?"Escaneie o código com WhatsApp > Aparelhos conectados":"O QR Code está sendo gerado"};
 }catch(e){
  if(/Already connected/i.test(e.message))return {status:"VERIFYING",connected:false,qr:null,message:"O gateway informa uma conexão anterior. Clique em Reconectar para reiniciar a sessão."};
  return {status:status.status,connected:false,qr:null,message:"Aguardando QR Code. O servidor pode demorar alguns segundos."};
 }
}
export async function waDisconnect(requestedSession){
 const current=await waControlStatus(requestedSession);
 if(!current.ok)throw Error("Não foi possível verificar o WhatsApp antes da desconexão. Confira a conexão do gateway.");
 if(!current.hasSession)return {ok:true,connected:false,status:"DISCONNECTED",verified:true};
 const sid=current.sessionId;
 // stop only pauses the socket; logout revokes the pairing and requires a
 // fresh QR Code. Never claim success before read-back verification.
 if(!requestedSession)setSetting("paused",true);
 setSetting("waakg_disconnect_requested_at",new Date().toISOString());
 if(current.status!=="LOGGED_OUT"){
  await waRequest("/api/sessions/"+encodeURIComponent(sid)+"/logout",{method:"POST",data:{}});
 }
 for(let attempt=0;attempt<7;attempt++){
  const check=await waControlStatus(requestedSession);
  if(check.ok&&!check.connected&&check.status==="LOGGED_OUT"){
   setSetting("waakg_disconnect_verified_at",new Date().toISOString());
   return {ok:true,connected:false,status:check.status,verified:true,reconnectRequiresQr:true};
  }
  if(attempt<6)await new Promise(resolve=>setTimeout(resolve,400));
 }
 throw Error("O gateway não confirmou a desconexão. O envio foi pausado; confira a sessão antes de continuar.");
}

export async function waIdentityStatus(){
 const state=await waControlStatus();
 if(!state.ok||!state.sessionId)return {connected:false,numberSuffix:null,sessionFound:false};
 try{
  const detail=await waRequest("/api/sessions/"+encodeURIComponent(state.sessionId));
  const raw=String(detail.data?.me?.id||detail.data?.me?.jid||"");
  const digits=raw.split("@")[0].split(":")[0].replace(/\\D/g,"");
  return {connected:state.connected,numberSuffix:digits?digits.slice(-4):null,sessionFound:true};
 }catch{return {connected:state.connected,numberSuffix:null,sessionFound:true};}
}
export async function waSessionList(){
 const listed=await waRequest('/api/sessions');
 const arr=Array.isArray(listed.data)?listed.data:[];
 const items=await Promise.all(managedSessions().map(async row=>({...row,...await waControlStatus(row.session_id,arr),outreach:sessionOutreachBudget(row.session_id)})));
 return {items,connected:items.some(x=>x.connected),rotation:'round_robin',globalCadence:true};
}
export async function waCreateSession(label){
 const name=String(label||'').trim();
 if(!name||name.length>70)throw Error('Informe um nome de até 70 caracteres para o WhatsApp');
 const sessionId='prospector-'+randomUUID();
 const created=await waRequest('/api/sessions',{method:'POST',data:{name,sessionId}});
 if(created.data?.sessionId!==sessionId)throw Error('O gateway não confirmou a criação da sessão');
 registerSession(sessionId,name);
 if(!selectedWaSession())setSetting(sessionKey,sessionId);
 return {sessionId,label:name,...await waConnect(sessionId)};
}
export const BALANCED_SENDER_SUFFIXES=['7336','2994'];
export const BALANCED_SENDER_LIMIT=45;
export function balancedSenderCount(suffix,sessionId,at=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at).map(p=>[p.type,p.value]));
 const day=parts.year+'-'+parts.month+'-'+parts.day;
 const rows=all(`SELECT DISTINCT i.lead_id FROM prospecting_batch_items i LEFT JOIN lead_whatsapp_routes r ON r.lead_id=i.lead_id WHERE i.status IN ('SENDING','SENT','UNKNOWN') AND date(i.attempt_at,'-3 hours')=? AND (i.sender_suffix=? OR (i.sender_suffix IS NULL AND r.session_id=?))`,day,suffix,sessionId);
 return rows.length;
}
export function chooseBalancedSender(items,cursor,counts){
 const pair=BALANCED_SENDER_SUFFIXES.map(suffix=>items.filter(x=>x.connected&&x.numberSuffix===suffix));
 if(pair.some(group=>group.length>1))return {connected:false,reason:'AMBIGUOUS_SENDER_IDENTITY'};
 const available=pair.flatMap((group,index)=>group.map(sender=>({sender,index})));
 if(!available.length)return {connected:false,reason:'NO_VERIFIED_SENDER'};
 if(available.length===1){
  const {sender,index}=available[0];
  if(counts[index]>=BALANCED_SENDER_LIMIT)return {connected:false,reason:'PER_SENDER_DAILY_LIMIT'};
  return {connected:true,sessionId:sender.session_id,numberSuffix:sender.numberSuffix,cursor};
 }
 const [first,second]=pair.map(group=>group[0]);
 const a=counts[0],b=counts[1];
 if(a>=BALANCED_SENDER_LIMIT&&b>=BALANCED_SENDER_LIMIT)return {connected:false,reason:'PER_SENDER_DAILY_LIMIT'};
 const chosen=a===0&&b===0?first:a<b?first:b<a?second:cursor===first.session_id?second:first;
 if(counts[chosen===first?0:1]>=BALANCED_SENDER_LIMIT)return {connected:false,reason:'PER_SENDER_DAILY_LIMIT'};
 return {connected:true,sessionId:chosen.session_id,numberSuffix:chosen.numberSuffix,cursor};
}
export async function selectApproachSender(at=new Date()){
 const pool=await waSessionList(),cursor=rotationCursor();
 if(balancedApproachMode()){
  const counts=BALANCED_SENDER_SUFFIXES.map(suffix=>balancedSenderCount(suffix,pool.items.find(x=>x.connected&&x.numberSuffix===suffix)?.session_id||'',at));
  return chooseBalancedSender(pool.items,cursor,counts);
 }
 const sessionId=nextConnectedSession(managedSessions().map(x=>x.session_id),pool.items.filter(x=>x.connected).map(x=>x.session_id),cursor);
 return {connected:!!sessionId,sessionId,cursor,reason:'OFFLINE'};
}
export async function waOperationalStatus(){
 if(balancedApproachMode()){
  const pool=await waSessionList();
  const counts=BALANCED_SENDER_SUFFIXES.map(suffix=>balancedSenderCount(suffix,pool.items.find(x=>x.connected&&x.numberSuffix===suffix)?.session_id||''));
  const sender=chooseBalancedSender(pool.items,rotationCursor(),counts);
  return {ok:pool.items.some(x=>x.ok),connected:pool.connected,approachReady:sender.connected,approachReason:sender.reason||null,status:pool.connected?'CONNECTED':'DISCONNECTED',totalSessions:pool.items.length,sessionId:selectedWaSession()};
 }
 if(managedSessions().length<=1){const status=await waControlStatus();return {...status,approachReady:status.connected};}
 const pool=await waSessionList();
 return {ok:pool.items.some(x=>x.ok),connected:pool.connected,approachReady:pool.connected,status:pool.connected?'CONNECTED':'DISCONNECTED',totalSessions:pool.items.length,sessionId:selectedWaSession()};
}
