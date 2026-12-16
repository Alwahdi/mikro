import { NextRequest, NextResponse } from "next/server";
import postgres from "postgres";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;

const KEY="pg-direct-261216-q7";

export async function GET(req:NextRequest){
  if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});
  const url=process.env.POSTGRES_URL;
  if(!url)return NextResponse.json({ok:false,error:"POSTGRES_URL missing"},{status:500});
  const sql=postgres(url,{ssl:"require",max:1,connect_timeout:10,idle_timeout:1,max_lifetime:30});
  try{
    const now=await sql`select now() as now,current_database() as db`;
    const tasks=await sql`select id,enabled,last_status,next_run_at from public.tg_scheduled_tasks where network_id=${"bbc3c266-f516-4b83-a8ec-219729900869"} order by created_at desc limit 10`;
    return NextResponse.json({ok:true,now,tasks});
  }catch(error){
    return NextResponse.json({ok:false,error:error instanceof Error?error.message:String(error)},{status:500});
  }finally{await sql.end({timeout:1});}
}