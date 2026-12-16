import { NextRequest, NextResponse } from "next/server";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const IN_KEY="relay-x26-914d";
const EDGE_KEY="rec-x26-7f3b19c2a84e";
export async function GET(req:NextRequest){
  if(req.nextUrl.searchParams.get("k")!==IN_KEY)return NextResponse.json({ok:false},{status:401});
  const action=req.nextUrl.searchParams.get("action")||"health";
  const url="https://hzmhzsggybuaauukjdjs.supabase.co/functions/v1/db-recovery-x26?action="+encodeURIComponent(action)+"&k="+EDGE_KEY;
  try{
    const r=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(45000)});
    const text=await r.text();
    return new NextResponse(text,{status:r.status,headers:{"content-type":r.headers.get("content-type")||"application/json"}});
  }catch(e){
    return NextResponse.json({ok:false,error:e instanceof Error?e.message:String(e)},{status:500});
  }
}