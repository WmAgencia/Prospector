// One-time archive of an existing chat between the two operator-owned test
// sessions. No messages, no cross-workspace contacts, no background retries.
export async function archiveOwnedPulsePair({list,check,request,reserve,record}){
 const rows=await list();
 const labels=['WhatsApp principal','Consecom'];
 const pair=labels.map(label=>rows.filter(row=>row.label===label));
 if(pair.some(group=>group.length!==1))return {state:'PAIR_NOT_UNIQUE',items:[]};
 const sessions=pair.map(group=>group[0]);
 if(sessions[0].session_id===sessions[1].session_id)return {state:'PAIR_NOT_UNIQUE',items:[]};
 const statuses=await Promise.all(sessions.map(s=>check(s.session_id)));
 if(statuses.some((s,i)=>!s?.ok||!s.connected||s.sessionId!==sessions[i].session_id||!/^\d{10,15}$/.test(s.number||''))||statuses[0].number===statuses[1].number)return {state:'PAIR_NOT_CONNECTED',items:[]};
 const targets=sessions.map((s,i)=>({session:s.session_id,label:s.label,jid:statuses[1-i].number+'@s.whatsapp.net'}));
 const path=t=>'/api/chat/'+encodeURIComponent(t.session)+'/'+encodeURIComponent(t.jid);
 // The peer's exact authenticated phone must already have message history in
 // each account. Never create a conversation or guess an alternate LID.
 const histories=await Promise.all(targets.map(t=>request(path(t))));
 if(histories.some(h=>h?.status!==true||!Array.isArray(h.data)||!h.data.length))return {state:'NO_EXISTING_CHAT_ON_BOTH_SIDES',items:[]};
 if(!await reserve())return {state:'ALREADY_ATTEMPTED',items:[]};
 const items=[];
 for(const t of targets){
  try{
   const result=await request(path(t)+'/archive',{method:'PUT',data:{archive:true}});
   items.push({label:t.label,state:result?.success===true?'GATEWAY_ACCEPTED':'UNCONFIRMED'});
  }catch{items.push({label:t.label,state:'UNCONFIRMED'});}
 }
 const result={state:items.every(x=>x.state==='GATEWAY_ACCEPTED')?'GATEWAY_ACCEPTED':'PARTIAL_OR_UNCONFIRMED',items};
 await record(result);
 return result;
}
