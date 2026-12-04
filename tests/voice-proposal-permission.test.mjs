import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptsTranscribedProposalAudio} from '../dashboard/prospector-sales-signals.mjs';
import {audioContainerFilename} from '../dashboard/waakg-audio-inbound.mjs';
test('explicit spoken permission in Brazilian Portuguese',()=>{
 for(const text of ['Pode mandar.','Sim, pode enviar o áudio.','Bom dia, pode mandar, obrigada.','Pode enviar o áudio aqui.','Pode mandar sim.','Claro, pode enviar a proposta.'])assert.equal(acceptsTranscribedProposalAudio(text),true,text);
 for(const text of ['Oi, tudo bem?','Não pode mandar.','Pode mandar amanhã.','Será que pode enviar?','Ela perguntou se pode mandar.','Talvez pode enviar.','Pode mandar, mas agora não.','Qual seria o assunto?'])assert.equal(acceptsTranscribedProposalAudio(text),false,text);
});
test('WhatsApp voice note mislabeled mp3 is uploaded as Ogg',()=>{
 assert.equal(audioContainerFilename(Buffer.concat([Buffer.from('OggS'),Buffer.alloc(256)]),'session-ABC.mp3'),'session-ABC.ogg');
 assert.equal(audioContainerFilename(Buffer.from('ID3fake'),'session-ABC.mp3'),'session-ABC.mp3');
 assert.equal(audioContainerFilename(Buffer.from('0000ftyp'),'session-ABC.mp3'),'session-ABC.m4a');
});
