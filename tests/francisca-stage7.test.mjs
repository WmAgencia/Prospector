import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyStageSeven} from '../dashboard/francisca-stage7.mjs';
const fake=(intent,evidence,confidence=.96)=>async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({intent,evidence,confidence})}}]})});
for(const [text,intent] of [['Não tenho interesse no momento','declined'],['Agora não, obrigado','declined'],['Pare de me mandar mensagens','opt_out'],['Quero falar com uma pessoa','human']]){
 test(text,async()=>{const got=await classifyStageSeven({text,key:'test',fetchFn:()=>{throw Error('must not call AI');}});assert.equal(got.intent,intent);});
}
for(const [text,intent] of [['Obrigado','declined'],['Obrigada!','declined'],['Muito obrigado pela atenção.','declined'],['Valeu','declined'],['brigadão viu','declined'],['vlw pela atenção','declined'],['show agradeço de coração','declined'],['então moço eu agradeço viu mas por aqui a gente tá bem','declined'],['obg, me manda os detalhes','interested'],['agradeço, mas qual o prazo?','question'],['valeu, vamos fechar então','commitment'],['obrigado pelo áudio, vou ouvir agora','deferred'],['Gostei, quero entender melhor','interested'],['Quanto custa?','question'],['Vamos fechar','commitment'],['Vou pensar e falar com meu sócio','deferred'],['Obrigado, quero saber mais','interested'],['Obrigada, quanto custa?','question'],['Achei caro, dá para parcelar?','question']]){
 test(text,async()=>{let calls=0;const got=await classifyStageSeven({text,key:'test',fetchFn:async(url,opts)=>{calls++;const payload=JSON.parse(opts.body);assert.match(payload.messages[0].content,/sentido da resposta inteira/);assert.equal(JSON.parse(payload.messages[1].content).latest,text);return fake(intent,text)();}});assert.equal(calls,1);assert.equal(got.intent,intent);assert.equal(got.reason,'AI_GROUNDED');});
}
test('AI cannot invent evidence or treat low confidence as commitment',async()=>{
 for(const f of [fake('commitment','quero comprar'),fake('commitment','Quanto custa?',.6),fake('commitment','Quanto custa?',1.1)])assert.equal((await classifyStageSeven({text:'Quanto custa?',key:'test',fetchFn:f})).intent,'uncertain');
});
test('AI failure is not interest or refusal',async()=>assert.equal((await classifyStageSeven({text:'Gostei',key:'test',fetchFn:async()=>{throw Error('offline');}})).intent,'uncertain'));

test('polite thanks with unavailable AI stays uncertain instead of using a phrase matcher',async()=>{assert.equal((await classifyStageSeven({text:'Obrigado',key:'',fetchFn:()=>{throw Error('must not call');}})).intent,'uncertain');});
