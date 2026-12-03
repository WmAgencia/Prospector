import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../dashboard/public/simple-app.js',import.meta.url),'utf8');
const helper=source.slice(source.indexOf('function confirmInApp('),source.indexOf('\nfunction nav(',source.indexOf('function confirmInApp(')));
function harness(valid=true){
 const callbacks={},formEvents={},form={addEventListener:(n,f)=>formEvents[n]=f,reportValidity:()=>valid};
 const dialog={open:false,returnValue:'',setAttribute(){},remove(){},querySelector(s){return s==='form'?form:{addEventListener:(n,f)=>callbacks.cancelButton=f};},addEventListener(n,f){callbacks[n]=f;},showModal(){this.open=true;},close(value){this.open=false;this.returnValue=value;callbacks.close();}};
 const ctx=vm.createContext({document:{createElement:()=>dialog,body:{append(){}}},esc:s=>String(s),FormData:class{*[Symbol.iterator](){yield ['quantity','30'];}}});
 vm.runInContext(helper,ctx);
 const promise=ctx.confirmInApp({title:'Adicionar leads',confirmLabel:'Aplicar'});
 return {promise,dialog,callbacks,submit(){const result={prevented:false,stopped:false};formEvents.submit({preventDefault(){result.prevented=true;},stopPropagation(){result.stopped=true;}});return result;}};
}
test('Apply closes dialog explicitly and passes quantity to caller',async()=>{
 const h=harness();
 assert.deepEqual(h.submit(),{prevented:true,stopped:true});
 assert.equal(h.dialog.open,false);
 assert.equal((await h.promise).quantity,'30');
});
test('invalid values remain in dialog; cancellation still works',async()=>{
 const h=harness(false);h.submit();assert.equal(h.dialog.open,true);h.callbacks.cancelButton();assert.equal(await h.promise,null);
});
