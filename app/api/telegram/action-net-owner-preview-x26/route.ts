import { NextRequest, NextResponse } from "next/server";
import { dbGet, dbInsert } from "@/lib/telegram-db";
import { runDueTasksSafe } from "@/lib/telegram-task-runner-safe";
export const runtime="nodejs"; export const dynamic="force-dynamic"; export const maxDuration=300;
const OWNER=714096234, NETWORK="28973042-35df-43b7-bf58-146feeb69038", KEY="action-preview-owner-191226-x1", RUN="action-net-owner-20261218-v1";
type Task={payload?:Record<string,unknown>|null};
export async function GET(req:NextRequest){
 if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});
 const rows=await dbGet<Task>("tg_scheduled_tasks",{telegram_user_id:"eq."+OWNER,network_id:"eq."+NETWORK,task_type:"eq.vlan_daily_report",select:"payload",order:"created_at.desc",limit:"100"});
 if(!rows.some(x=>x.payload?.preview_run_id===RUN)){
  await dbInsert("tg_scheduled_tasks",{telegram_user_id:OWNER,network_id:NETWORK,task_type:"vlan_daily_report",payload:{chat_id:OWNER,network_label:"أكشن نت",preview_v2:true,one_time_preview:true,preview_run_id:RUN,report_day:"2026-12-18",spec:{kind:"daily",hour:0,minute:5,text:"تقرير VLAN تجريبي - أكشن نت"}},schedule_text:"preview-once-owner-only",timezone:"Asia/Aden",next_run_at:new Date(Date.now()-5000).toISOString(),last_status:"preview-scheduled",enabled:true});
 }
 const results=await runDueTasksSafe(); return NextResponse.json({ok:true,results});
}