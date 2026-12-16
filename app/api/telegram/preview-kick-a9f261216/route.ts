import { NextRequest, NextResponse } from "next/server";
import { dbGet, dbInsert } from "@/lib/telegram-db";

export const runtime="nodejs";
export const dynamic="force-dynamic";

const USER_ID=714096234;
const NETWORK_ID="bbc3c266-f516-4b83-a8ec-219729900869";
const KEY="mofabeek-preview-261216-x91";

type Task={id:string;enabled:boolean;payload?:Record<string,unknown>|null};

export async function GET(req:NextRequest){
  if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});
  const rows=await dbGet<Task>("tg_scheduled_tasks",{
    telegram_user_id:"eq."+USER_ID,
    network_id:"eq."+NETWORK_ID,
    task_type:"eq.vlan_daily_report",
    select:"id,enabled,payload",
    order:"created_at.desc",
    limit:"50",
  });
  const active=rows.find(x=>x.enabled&&x.payload?.one_time_preview===true);
  if(active)return NextResponse.json({ok:true,existing:active.id});
  const at=new Date(Date.now()-5000).toISOString();
  const inserted=await dbInsert("tg_scheduled_tasks",{
    telegram_user_id:USER_ID,
    network_id:NETWORK_ID,
    task_type:"vlan_daily_report",
    payload:{
      chat_id:USER_ID,
      network_label:"Action-net",
      preview_v2:true,
      one_time_preview:true,
      report_day:"2026-12-15",
      spec:{kind:"daily",hour:0,minute:5,text:"تقرير VLAN تجريبي"},
    },
    schedule_text:"preview-once",
    timezone:"Asia/Aden",
    next_run_at:at,
    last_status:"preview-scheduled",
    enabled:true,
  });
  return NextResponse.json({ok:true,created:true,inserted});
}