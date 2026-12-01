import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptsProposalAudio} from '../dashboard/prospector-sales-signals.mjs';
test('explicit consent to forward audio to the responsible person',()=>{
 assert.equal(acceptsProposalAudio('pode sim que encaminho para a pessoa responsável'),true);
 assert.equal(acceptsProposalAudio('*Silai (Administrativo e Financeiro):*\npode sim que encaminho para a pessoa responsável'),true);
 assert.equal(acceptsProposalAudio('não pode enviar, não tenho interesse'),false);
 assert.equal(acceptsProposalAudio('vou encaminhar para a pessoa responsável'),false);
 assert.equal(acceptsProposalAudio('pode sim que encaminho para a pessoa responsável, mas não quero'),false);
});