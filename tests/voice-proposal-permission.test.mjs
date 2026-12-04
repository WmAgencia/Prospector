import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptsTranscribedProposalAudio} from '../dashboard/prospector-sales-signals.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.PROSPECTOR_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'prospector-spoken-consent-'));
process.env.WA_AKG_SESSION_ID='consecom-principal';
process.env.PROSPECTOR_PITCH_AUDIO_ENABLED='true';
const db=await import('../dashboard/db.mjs');
const {audioContainerFilename,queueInboundAudio,processAudioJobs}=await import('../dashboard/waakg-audio-inbound.mjs');
const {registerGreeting,introductionStatus}=await import('../dashboard/prospecting-introduction.mjs');
const {recordInboundTranscript}=await import('../dashboard/waakg-bridge.mjs');
test('explicit spoken permission in Brazilian Portuguese',()=>{
 for(const text of ['Pode mandar.','Sim, pode enviar o áudio.','Bom dia, pode mandar, obrigada.','Pode enviar o áudio aqui.','Pode mandar sim.','Claro, pode enviar a proposta.'])assert.equal(acceptsTranscribedProposalAudio(text),true,text);
 for(const text of ['Oi, tudo bem?','Não pode mandar.','Pode mandar amanhã.','Será que pode enviar?','Ela perguntou se pode mandar.','Talvez pode enviar.','Pode mandar, mas agora não.','Qual seria o assunto?'])assert.equal(acceptsTranscribedProposalAudio(text),false,text);
});
test('WhatsApp voice note mislabeled mp3 is uploaded as Ogg',()=>{
 assert.equal(audioContainerFilename(Buffer.concat([Buffer.from('OggS'),Buffer.alloc(256)]),'session-ABC.mp3'),'session-ABC.ogg');
 assert.equal(audioContainerFilename(Buffer.from('ID3fake'),'session-ABC.mp3'),'session-ABC.mp3');
 assert.equal(audioContainerFilename(Buffer.from('0000ftyp'),'session-ABC.mp3'),'session-ABC.m4a');
});

test('received voice note enters existing inbox and queues original pitch exactly once',async()=>{
 const session='consecom-principal',number='5515998761234',jid=number+'@s.whatsapp.net';
 const lead=db.addLead({business:'Empresa teste',phone:number,source:'maps_extension',contact_permission:true}).lead;
 db.audit('CONSENT_UPDATED',lead.id,{permitted:true,evidence:'Autorização de teste'});
 const greetingId=db.id(),thread=db.getThread(lead.id,jid);
 db.addMessage({threadId:thread.id,providerId:'prospect-queue:'+greetingId,direction:'out',body:'Olá, tudo bem?',status:'sent'});
 assert.equal(registerGreeting({leadId:lead.id,greetingId,sessionId:session}),true);
 db.run("UPDATE prospecting_introductions SET stage='SENT',sent_at=? WHERE lead_id=?",db.now(),lead.id);
 db.addMessage({threadId:thread.id,providerId:'intro:'+greetingId,direction:'out',body:'Posso mandar um áudio explicando a proposta?',status:'sent'});
 const providerId=session+':VOICE_TEST_01',fileUrl='/api/media/'+session+'-VOICE_TEST_01.mp3';
 assert.equal(queueInboundAudio({providerId,sessionId:session,jid,fileUrl}).queued,true);
 const result=await processAudioJobs({download:async()=>({buffer:Buffer.concat([Buffer.from('OggS'),Buffer.alloc(300)]),filename:'voice.mp3'}),transcribe:async()=>({text:'Bom dia, pode mandar, obrigada.',model:'test'}),deliver:recordInboundTranscript});
 assert.equal(result.status,'DONE',JSON.stringify(result));
 assert.equal(introductionStatus(lead.id).stage,'VOICE_WAITING');
 assert.equal(queueInboundAudio({providerId,sessionId:session,jid,fileUrl}).queued,false);
 assert.equal(db.one('SELECT COUNT(*) n FROM waakg_inbox WHERE provider_id=?',providerId).n,1);
});
test.after(()=>{db.db.close();fs.rmSync(process.env.PROSPECTOR_DATA_DIR,{recursive:true,force:true});});
