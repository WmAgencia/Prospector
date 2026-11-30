import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../dashboard/public/simple-app.js',import.meta.url),'utf8');
const reload=source.slice(source.indexOf('async function reloadCurrentView(ticket){'),source.indexOf('document.addEventListener("click",async ev=>'));
const routes={overview:['loadKanban'],conversations:['loadChats'],training:['loadTraining'],credits:['loadCredits'],prospects:['loadProspects','loadCalendar','loadScope'],approvals:['loadApprovals'],connections:['refreshWa'],pulse:['loadPulse'],settings:['/api/state','loadOutreachHours']};
function context(view,role='client',failed=false){
 const calls=[];
 const ctx={view,platformContext:{role},workspaceInitialized:false,location:{hash:'#/'+view,pathname:'/',search:''},history:{replaceState(){}},root:{},esc:String,render(){},n(){},lastRefresh:0,initialPageLoading:true,initialPageError:'',loadedViews:new Set(),pageLoadSequence:1,reloadView:'',kanban:null,kanbanError:'',approvalData:null,approvalListError:'',prospects:null,prospectError:'',trainingState:null,creditState:null,masterMetrics:null,state:null,wa:null,pulseSnapshot:null,pulseError:'',chatDataLoaded:false,
 api:async path=>{if(path==='/api/platform/context')return {role};calls.push(path);return {settings:{paused:false}};}};
 const data={loadKanban:['kanban',{}],loadChats:['chatDataLoaded',true],loadTraining:['trainingState',{}],loadCredits:['creditState',{}],loadProspects:['prospects',{}],loadApprovals:['approvalData',{}],refreshWa:['wa',{status:'CONNECTED'}],loadPulse:['pulseSnapshot',{items:[]}],loadMasterMetrics:['masterMetrics',{}]};
 for(const name of [...new Set(Object.values(routes).flat().filter(x=>!x.startsWith('/')).concat(['loadClients','loadMasterMetrics']))]){
  ctx[name]=async()=>{calls.push(name);if(!failed&&data[name])ctx[data[name][0]]=data[name][1];};
 }
 vm.createContext(ctx);vm.runInContext(reload,ctx);
 return {ctx,calls};
}
for(const [view,expected] of Object.entries(routes))test('F5 restores '+view+' and calls its own loaders',async()=>{
 const {ctx,calls}=context(view);await ctx.reloadCurrentView(1);
 assert.deepEqual(calls,expected);
 assert.equal(ctx.view,view);assert.equal(ctx.initialPageLoading,false);assert.equal(ctx.initialPageError,'');assert.ok(ctx.loadedViews.has(view));
});
for(const [view,expected] of Object.entries({dashboard:['loadMasterMetrics'],clients:['loadClients','loadMasterMetrics'],credits:['loadClients','loadMasterMetrics'],settings:[]}))test('F5 restores master '+view,async()=>{
 const {ctx,calls}=context(view,'master');await ctx.reloadCurrentView(1);
 assert.deepEqual(calls,expected);assert.ok(ctx.loadedViews.has(view));
});
test('failed first response is not a loaded empty approvals page',async()=>{
 const {ctx}=context('approvals','client',true);await ctx.reloadCurrentView(1);
 assert.equal(ctx.loadedViews.has('approvals'),false);assert.ok(ctx.initialPageError);assert.equal(ctx.initialPageLoading,false);
});
test('navigating while request is pending cannot finalize an old page',async()=>{
 const {ctx}=context('approvals');ctx.loadApprovals=async()=>{ctx.pageLoadSequence=2;ctx.view='training';};
 await ctx.reloadCurrentView(1);assert.equal(ctx.loadedViews.has('approvals'),false);
});

test('Pulse menu sits between AI training and Credits',()=>{assert.match(source,/training:"Treinamento da IA",pulse:"Prospector Pulse",credits:"Créditos"/);});
