import {all,one,getSetting} from './db.mjs';
import {daySP} from './radar.mjs';
import {balancedApproachMode} from './approach-cadence.mjs';
export const DAILY_APPROACH_LIMIT=250;
export function dailyApproachBudget(at=new Date()){
 const day=daySP(at),since=new Date(at.getTime()-48*3600000).toISOString();
 // Tenant/operator daily cap is authoritative. The hard upper bound only
 // prevents accidentally configuring an unlimited dispatch volume.
 const configured=Number(getSetting('daily_limit',80));
 const baseLimit=Number.isFinite(configured)?Math.min(DAILY_APPROACH_LIMIT,Math.max(1,Math.floor(configured))):80;
 const extra=getSetting('daily_approach_override',null);
 const configuredLimit=extra?.day===day&&Number.isInteger(extra.limit)?Math.min(DAILY_APPROACH_LIMIT,Math.max(baseLimit,extra.limit)):baseLimit;
 const limit=balancedApproachMode()?Math.min(90,configuredLimit):configuredLimit;
 const events=all("SELECT lead_id,status,updated_at AS at FROM jobs WHERE execution_id IS NOT NULL AND step_index=0 AND status IN ('SENT','UNKNOWN','SENDING') AND updated_at>=?",since);
 if(one("SELECT 1 FROM sqlite_master WHERE name='prospecting_batch_items'"))events.push(...all("SELECT lead_id,status,attempt_at AS at FROM prospecting_batch_items WHERE status IN ('SENT','UNKNOWN','SENDING') AND attempt_at>=?",since));
 const counted=new Set(events.filter(x=>x.at&&daySP(new Date(x.at))===day).map(x=>x.lead_id)).size;
 return {day,limit,counted,remaining:Math.max(0,limit-counted),scope:'all_connected_numbers'};
}
