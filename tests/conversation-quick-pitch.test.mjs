import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
const temp=fs.mkdtempSync(os.tmpdir()+'/prospector-quick-pitch-');
process.env.PROSPECTOR_DATA_DIR=temp;
const {quickPitchStates,registeredMapsLink,resolveConversationLead}=await import('../dashboard/conversation-quick-pitch.mjs');
const d=await import('../dashboard/db.mjs');
test('quick proposal actions are limited to eligible unattempted media and confirmed audio',()=>{
 const base={eligible:true,ready:true,intro:{stage:'SENT'},audio:null,video:null};
 assert.equal(quickPitchStates(base).audio.canSend,true);
 assert.equal(quickPitchStates(base).video.canSend,false);
 assert.equal(quickPitchStates({...base,eligible:false}).audio.canSend,false);
 for(const status of ['ACCEPTED','UNKNOWN','SENDING','SENT','DELIVERED','READ','CANCELLED'])assert.equal(quickPitchStates({...base,audio:{status}}).audio.canSend,false);
 const video={...base,intro:{stage:'VOICE_SENT',followup_status:'WAITING'},audio:{status:'SENT'}};
 assert.equal(quickPitchStates(video).video.canSend,true);
 assert.equal(quickPitchStates({...video,audio:{status:'ACCEPTED'}}).video.canSend,false);
 assert.equal(quickPitchStates({...video,video:{status:'UNKNOWN'}}).video.canSend,false);
 assert.equal(quickPitchStates({...video,intro:{stage:'VOICE_SENT',followup_status:'SENT'}}).video.state,'REVIEW');
});
test('only persisted Google Maps origins or place identifiers become map links',()=>{
 assert.equal(registeredMapsLink([{source:'maps_extension',identity:'https://www.google.com/maps/place/Empresa'}]),'https://www.google.com/maps/place/Empresa');
 assert.equal(registeredMapsLink([{source:'osm',identity:'https://example.com/maps'}]),null);
 assert.equal(registeredMapsLink([{source:'maps_extension',identity:'javascript:alert(1)'}]),null);
 assert.equal(registeredMapsLink([{source:'maps_extension',identity:'https://www.google.com.evil.com/maps'}]),null);
 assert.match(registeredMapsLink([{source:'google_places',identity:'ChIJabcdef123456'}]),/query_place_id=ChIJabcdef123456/);
 assert.equal(resolveConversationLead('wa:5515999990001@s.whatsapp.net'),null);
});
test.after(()=>{d.db.close();fs.rmSync(temp,{recursive:true,force:true});});
