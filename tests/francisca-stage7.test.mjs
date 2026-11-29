import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyStageSeven} from '../dashboard/francisca-stage7.mjs';
const fake=(intent,evidence,confidence=.96)=>async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({intent,evidence,confidence})}}]})});
for(const [text,intent] of [['Não tenho interesse no momento','declined'],['Agora não, obrigado','declined'],['Obrigado','declined'],['Obrigada!','declined'],['Muito obrigado pela atenção.','declined'],['Valeu','declined'],['Pare de me mandar mensagens','opt_out'],['Quero falar com uma pessoa','human']]){
 test(text,async()=>{const got=await classifyStageSeven({text,key:'test',fetchFn:()=>{throw Error('must not call AI');}});assert.equal(got.intent,intent);});
}
for(const [text,intent] of [['Gostei, quero entender melhor','interested'],['Quanto custa?','question'],['Vamos fechar','commitment'],['Vou pensar e falar com meu sócio','deferred'],['Obrigado, quero saber mais','interested'],['Obrigada, quanto custa?','question'],['Achei caro, dá para parcelar?','question']]){
 test(text,async()=>{const got=await classifyStageSeven({text,key:'test',fetchFn:fake(intent,text)});assert.equal(got.intent,intent);});
}
test('AI cannot invent evidence or treat low confidence as commitment',async()=>{
 for(const f of [fake('commitment','quero comprar'),fake('commitment','Quanto custa?',.6),fake('commitment','Quanto custa?',1.1)])assert.equal((await classifyStageSeven({text:'Quanto custa?',key:'test',fetchFn:f})).intent,'uncertain');
});
test('AI failure is not interest or refusal',async()=>assert.equal((await classifyStageSeven({text:'Gostei',key:'test',fetchFn:async()=>{throw Error('offline');}})).intent,'uncertain'));
