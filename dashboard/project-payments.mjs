// Tenant-local project receipts. No checkout or WhatsApp message is triggered.
import {db,one,all,run,now,audit,tx} from './db.mjs';
db.exec(`CREATE TABLE IF NOT EXISTS project_payments(
 lead_id TEXT PRIMARY KEY REFERENCES leads(id),total_cents INTEGER NOT NULL CHECK(total_cents>=2),
 entry_paid_at TEXT,delivery_paid_at TEXT,updated_at TEXT NOT NULL)`);
const autoTable=()=>!!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sales_payment_intents'");
function verified(leadId){return autoTable()?one("SELECT amount_cents,entry_cents,verified_at FROM sales_payment_intents WHERE lead_id=? AND status='PAYMENT_VERIFIED' AND verified_at IS NOT NULL",leadId):null;}
export function splitPayment(totalCents){
 if(!Number.isSafeInteger(totalCents)||totalCents<2||totalCents>500000000)throw Error('Informe um valor total válido.');
 const entryCents=Math.ceil(totalCents/2);
 return {entryCents,deliveryCents:totalCents-entryCents};
}
export function projectPayment(leadId){
 const row=one('SELECT * FROM project_payments WHERE lead_id=?',leadId),auto=verified(leadId);
 if(!row&&!auto)return null;
 const totalCents=row?.total_cents??auto.amount_cents;
 const parts=splitPayment(totalCents);
 // Existing verified PIX is recognized once; a full verified payment settles both portions.
 const autoEntry=auto&&auto.amount_cents===totalCents&&auto.entry_cents>=parts.entryCents?auto.verified_at:null;
 const autoDelivery=auto&&auto.amount_cents===totalCents&&auto.entry_cents===totalCents?auto.verified_at:null;
 const entryPaidAt=row?.entry_paid_at||autoEntry||null,deliveryPaidAt=row?.delivery_paid_at||autoDelivery||null;
 const receivedCents=(entryPaidAt?parts.entryCents:0)+(deliveryPaidAt?parts.deliveryCents:0);
 return {totalCents,...parts,entryPaidAt,deliveryPaidAt,receivedCents,balanceCents:totalCents-receivedCents,priceLocked:!!(entryPaidAt||deliveryPaidAt||auto)};
}
export function saveProjectPayment(leadId,{totalCents,markEntry=false,markDelivery=false}={}){
 const parts=splitPayment(totalCents);
 if(typeof markEntry!=='boolean'||typeof markDelivery!=='boolean')throw Error('Seleção inválida.');
 return tx(()=>{
  if(!one('SELECT 1 FROM leads WHERE id=?',leadId))throw Error('Cliente não encontrado.');
  const existing=projectPayment(leadId),auto=verified(leadId);
  if(existing?.priceLocked&&existing.totalCents!==totalCents)throw Error('Valor bloqueado: já existe recebimento registrado.');
  if(auto&&auto.amount_cents!==totalCents)throw Error('Valor diferente do pagamento PIX já conferido.');
  const at=now(),newEntry=markEntry&&!existing?.entryPaidAt,newDelivery=markDelivery&&!existing?.deliveryPaidAt;
  const entryAt=existing?.entryPaidAt||(newEntry?at:null),deliveryAt=existing?.deliveryPaidAt||(newDelivery?at:null);
  run(`INSERT INTO project_payments(lead_id,total_cents,entry_paid_at,delivery_paid_at,updated_at) VALUES(?,?,?,?,?)
   ON CONFLICT(lead_id) DO UPDATE SET total_cents=excluded.total_cents,entry_paid_at=COALESCE(project_payments.entry_paid_at,excluded.entry_paid_at),
   delivery_paid_at=COALESCE(project_payments.delivery_paid_at,excluded.delivery_paid_at),updated_at=excluded.updated_at`,leadId,totalCents,entryAt,deliveryAt,at);
  if(newEntry)audit('PROJECT_PAYMENT_RECEIVED',leadId,{installment:'entry',amountCents:parts.entryCents});
  if(newDelivery)audit('PROJECT_PAYMENT_RECEIVED',leadId,{installment:'delivery',amountCents:parts.deliveryCents});
  return projectPayment(leadId);
 });
}
export function projectFinance(){
 const ids=all('SELECT lead_id FROM project_payments'+(autoTable()?" UNION SELECT lead_id FROM sales_payment_intents WHERE status='PAYMENT_VERIFIED' AND verified_at IS NOT NULL":''));
 let receivedCents=0,balanceCents=0,totalCents=0;
 for(const {lead_id} of ids){const p=projectPayment(lead_id);if(!p)continue;receivedCents+=p.receivedCents;balanceCents+=p.balanceCents;totalCents+=p.totalCents;}
 return {receivedCents,balanceCents,totalCents,projects:ids.length};
}
