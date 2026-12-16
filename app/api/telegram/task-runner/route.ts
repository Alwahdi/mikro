import { NextRequest, NextResponse } from "next/server";
import { runAgentTargetAlertChecks } from "@/lib/telegram-alert-agent-targets";
import { runVlanUsageCollector } from "@/lib/telegram-vlan-daily-report";
import { runAlertChecksV2 } from "@/lib/telegram-alert-worker-v2";
import { dbGet, dbInsert } from "@/lib/telegram-db";
import { runDueTasksSafe } from "@/lib/telegram-task-runner-safe";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

type Config={key:string;value:string};
type PreviewTask={id:string;payload?:Record<string,unknown>|null};

async function ensureIsolatedMofabeekPreview(){
  const userId=714096234;
  const networkId="bbc3c266-f516-4b83-a8ec-219729900869";
  const runId="mofabeek-v2-20261216-1";
  const rows=await dbGet<PreviewTask>("tg_scheduled_tasks",{
    telegram_user_id:"eq."+userId,
    network_id:"eq."+networkId,
    task_type:"eq.vlan_daily_report",
    select:"id,payload",
    order:"created_at.desc",
    limit:"100",
  });
  if(rows.some(x=>x.payload?.preview_run_id===runId))return false;
  await dbInsert("tg_scheduled_tasks",{
    telegram_user_id:userId,
    network_id:networkId,
    task_type:"vlan_daily_report",
    payload:{
      chat_id:userId,
      network_label:"Action-net",
      preview_v2:true,
      one_time_preview:true,
      preview_run_id:runId,
      report_day:"2026-12-15",
      spec:{kind:"daily",hour:0,minute:5,text:"تقرير VLAN تجريبي"},
    },
    schedule_text:"preview-once",
    timezone:"Asia/Aden",
    next_run_at:new Date(Date.now()-5000).toISOString(),
    last_status:"preview-scheduled",
    enabled:true,
  });
  return true;
}
export async function POST(req:NextRequest){
  const rows=await dbGet<Config>("tg_system_config",{key:"eq.task_runner_secret",select:"key,value",limit:"1"});
  const expected=rows[0]?.value; const supplied=req.headers.get("x-runner-secret");
  if(!expected||supplied!==expected)return NextResponse.json({ok:false},{status:401});
  await ensureIsolatedMofabeekPreview();
  const vlanUsage=await runVlanUsageCollector();
  const results=await runDueTasksSafe();
  const alerts=await runAlertChecksV2();
  // The primary worker intentionally treats Agent interface/VLAN targets as
  // unavailable. This supplemental pass consumes v3 Agent telemetry and owns
  // only those target-specific Agent rules, without changing Direct behavior.
  const agentTargets=await runAgentTargetAlertChecks();
  return NextResponse.json({ok:true,processed:results.length,results,vlan_usage:vlanUsage,alert_networks:alerts.length,alerts,agent_target_alerts:agentTargets});
}
