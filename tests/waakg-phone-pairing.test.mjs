import test from 'node:test';
import assert from 'node:assert/strict';
import {createPhonePairing,normalizePairingPhone} from '../dashboard/waakg-phone-pairing.mjs';
function fixture(initial='SCAN_QR'){
 let state=initial,time=100000,calls=[];
 const pair=createPhonePairing({isManaged:id=>id==='own-session',status:async()=>({ok:true,connected:state==='CONNECTED',status:state}),connect:async id=>{calls.push(['connect',id]);state='SCAN_QR';},request:async (path,options)=>{calls.push([path,options]);return {data:{pairingCode:'ABCD1234'}};},clock:()=>time});
 return {pair,calls,advance:()=>time+=31000};
}
test('international number normalization and invalid input',()=>{
 assert.equal(normalizePairingPhone('+55 (15) 99999-9999'),'5515999999999');
 assert.equal(normalizePairingPhone('+351 912 345 678'),'351912345678');
 for(const p of ['123','000000000000','abc5515999999999','+55 15 99999 9999 extension 2',null])assert.throws(()=>normalizePairingPhone(p));
});
test('uses authenticated gateway pairing endpoint with owned session',async()=>{
 const f=fixture();assert.deepEqual(await f.pair({sessionId:'own-session',phoneNumber:'+55 15 99999-9999'}),{sessionId:'own-session',connected:false,pairingCode:'ABCD-1234'});
 assert.deepEqual(f.calls,[['/api/sessions/own-session/pair',{method:'POST',data:{phoneNumber:'5515999999999'}}]]);
 await assert.rejects(f.pair({sessionId:'other-session',phoneNumber:'5515999999999'}),/não pertence/);
 await assert.rejects(f.pair({sessionId:'own-session',phoneNumber:'5515999999999'}),/30 segundos/);
 f.advance();await f.pair({sessionId:'own-session',phoneNumber:'5515999999999'});assert.equal(f.calls.length,2);
});
test('already connected sessions are never restarted or paired',async()=>{
 const f=fixture('CONNECTED');assert.deepEqual(await f.pair({sessionId:'own-session',phoneNumber:'5515999999999'}),{sessionId:'own-session',connected:true});assert.equal(f.calls.length,0);
});
test('offline sessions start before requesting a pairing code',async()=>{
 const f=fixture('LOGGED_OUT');await f.pair({sessionId:'own-session',phoneNumber:'5515999999999'});assert.deepEqual(f.calls[0],['connect','own-session']);
});
test('connecting session does not request a code prematurely',async()=>{
 const f=fixture('CONNECTING');await assert.rejects(f.pair({sessionId:'own-session',phoneNumber:'5515999999999'}),/Preparando/);assert.equal(f.calls.length,0);
});
