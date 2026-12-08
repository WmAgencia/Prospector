import {randomInt} from 'node:crypto';
export const balancedApproachMode=()=>(process.env.NODE_TEST_CONTEXT?process.env.PROSPECTOR_TEST_BALANCED_DUAL_APPROACH==='true':process.env.PROSPECTOR_BALANCED_DUAL_APPROACH==='true')&&!process.env.PROSPECTOR_TENANT_ID;
export const BALANCED_INTERVAL_MS=335_000;
export const APPROACH_CADENCE=Object.freeze(balancedApproachMode()?{mode:'fixed',minSeconds:335,maxSeconds:335,minDifferenceSeconds:0,measuredFrom:'previous_attempt_finished'}:{mode:'random',minSeconds:90,maxSeconds:180,minDifferenceSeconds:5,measuredFrom:'previous_attempt_finished'});
export function chooseApproachInterval(previousMs=0,pick=randomInt){
 if(balancedApproachMode())return BALANCED_INTERVAL_MS;
 const candidates=Array.from({length:91},(_,i)=>(90+i)*1000).filter(ms=>Math.abs(ms-previousMs)>=5000);
 return candidates[pick(candidates.length)];
}
export const approachDueAt=clock=>Math.max(clock.last_attempt_ms||0,clock.last_finished_ms||0)+ (balancedApproachMode()?BALANCED_INTERVAL_MS:clock.interval_ms);
