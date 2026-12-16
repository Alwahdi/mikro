import { NextRequest, NextResponse } from "next/server";
import { dbGet, dbInsert } from "@/lib/telegram-db";
import { runDueTasksSafe } from "@/lib/telegram-task-runner-safe";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

const USER_ID=714096234;
const NETWORK_ID="bbc3c266-f516-4b83-a8ec-219729900869";
const KEY="sin1-preview-261216-r4";
const RUN_ID="mofabeek-v2-20261216-1";

type Task={id:string;enabled:boolean;payload?:Record<string,unknown>|null};

export async function GET(req:NextRequest){
  if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});
  const rows=await dbGet<Task>("tg_scheduled_tasks",{
    telegram_user_id:"eq."+USER_ID,
    network_id:"eq."+NETWORK_ID,
    task_type:"eq.vlan_daily_report",
    select:"id,enabled,payload",
    order:"created_at.desc",
    limit:"100",
  });
  if(!rows.some(x=>x.payload?.preview_run_id===RUN_ID)){
    await dbInsert("tg_scheduled_tasks",{
      telegram_user_id:USER_ID,
      network_id:NETWORK_ID,
      task_type:"vlan_daily_report",
      payload:{
        chat_id:USER_ID,
        network_label:"Action-net",
        preview_v2:true,
        one_time_preview:true,
        preview_run_id:RUN_ID,
        report_day:"2026-12-15",
        spec:{kind:"daily",hour:0,minute:5,text:"تقرير VLAN تجريبي"},
      },
      schedule_text:"preview-once",
      timezone:"Asia/Aden",
      next_run_at:new Date(Date.now()-5000).toISOString(),
      last_status:"preview-scheduled",
      enabled:true,
    });
  }
  const results=await runDueTasksSafe();
  return NextResponse.json({ok:true,results});
}