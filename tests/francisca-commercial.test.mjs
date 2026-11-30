import test from 'node:test';
import assert from 'node:assert/strict';
import {closingOffer,validCnpj,claimedReceipt,validateAnswer,planFranciscaTurn} from '../dashboard/francisca-commercial.mjs';
const config={mode:'complete',methods:['pix'],depositPercent:50,pixKey:'11222333000181'};
const fake=obj=>async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(obj)}}]})});
test('Pix must be verified and CNPJ must pass checksum',()=>{
 assert.equal(validCnpj(config.pixKey),true);
 assert.equal(validCnpj('11222333000180'),false);
 const saved=process.env.CONSECOM_PIX_VERIFIED;
 try{
  delete process.env.CONSECOM_PIX_VERIFIED;
  assert.equal(closingOffer(config,'entry'),null);
  process.env.CONSECOM_PIX_VERIFIED='true';
  const entry=closingOffer(config,'entry'),full=closingOffer(config,'full');
  assert.deepEqual([entry.amountCents,entry.entryCents,entry.remainingCents],[55000,27500,27500]);
  assert.deepEqual([full.amountCents,full.entryCents,full.remainingCents],[50000,50000,0]);
  assert.equal(closingOffer({...config,pixKey:'11222333000180'},'entry'),null);
 }finally{if(saved===undefined)delete process.env.CONSECOM_PIX_VERIFIED;else process.env.CONSECOM_PIX_VERIFIED=saved;}
});
test('A question or pending payment cannot trigger a new charge',async()=>{
 const args={text:'Quanto fica à vista?',key:'test',fetchFn:fake({action:'full',evidence:'à vista'})};
 assert.equal((await planFranciscaTurn({...args,intent:'question'})).action,'review');
 assert.equal((await planFranciscaTurn({...args,intent:'commitment',paymentPending:true})).action,'review');
});
test('Semantic decision must be grounded in the current turn',async()=>{
 const a=await planFranciscaTurn({text:'Fechamos então',intent:'commitment',key:'test',fetchFn:fake({action:'entry',evidence:'Fechamos'})});
 assert.equal(a.action,'entry');
 const b=await planFranciscaTurn({text:'Vou pensar',intent:'commitment',key:'test',fetchFn:fake({action:'entry',evidence:'Fechamos'})});
 assert.equal(b.action,'review');
});
test('Known pricing and content guards',()=>{
 assert.equal(validateAnswer('À vista via Pix fica R$ 500.'),true);
 assert.equal(validateAnswer('Fica R$ 350.'),false);
 assert.equal(validateAnswer('Sou Wesley.'),false);
 assert.equal(validateAnswer('https://example.com'),false);
 assert.equal(validateAnswer('Pagamento confirmado.'),false);
});
test('Photos and future receipt promises are not receipts',()=>{
 assert.equal(claimedReceipt('Seguem as fotos da loja'),false);
 assert.equal(claimedReceipt('Vou enviar o comprovante amanhã'),false);
 assert.equal(claimedReceipt('Segue o comprovante'),true);
 assert.equal(claimedReceipt(''),false);
});
