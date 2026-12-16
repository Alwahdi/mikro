import { NextRequest,NextResponse } from "next/server";
import { dbGet } from "@/lib/telegram-db";
import { decryptSecret } from "@/lib/telegram-crypto";
import { RouterOSClient } from "@/lib/routeros-api";
export const runtime="nodejs";export const dynamic="force-dynamic";export const maxDuration=60;
const KEY="action-diag-261216-x7",UID=5808784528,NID="28973042-35df-43b7-bf58-146feeb69038";
type N={id:string;telegram_user_id:number;host:string;port:number;username:string;password_ciphertext:string;protocol:"api"|"api-ssl";tls_verify:boolean;connection_mode:string};
export async function GET(req:NextRequest){
 if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});
 const n=(await dbGet<N>("tg_networks",{id:"eq."+NID,telegram_user_id:"eq."+UID,select:"*",limit:"1"}))[0];
 if(!n||n.connection_mode!=="direct")return NextResponse.json({ok:false,error:"network unavailable"},{status:404});
 const c=new RouterOSClient({host:n.host,port:n.port,username:n.username,password:decryptSecret(n.password_ciphertext),tls:n.protocol==="api-ssl",rejectUnauthorized:n.tls_verify,timeoutMs:20000});
 try{
  const active=await c.command("/ip/hotspot/active/print",["=.proplist=user,address,server,uptime,bytes-in,bytes-out,login-by"]);
  const users=await c.command("/ip/hotspot/user/print",["=.proplist=name,profile,disabled,bytes-in,bytes-out,uptime,limit-bytes-in,limit-bytes-out,limit-bytes-total"]);
  let um:any={ok:false,rows:0,error:null};
  try{const rows=await c.command("/tool/user-manager/session/print",["=.proplist=user,user-ip,from-time,till-time,download,upload"]);um={ok:true,rows:rows.length,sample:rows.slice(0,3)};}catch(e){um={ok:false,rows:0,error:e instanceof Error?e.message:String(e)}}
  return NextResponse.json({ok:true,active_count:active.length,user_count:users.length,active_sample:active.slice(0,5),user_sample:users.slice(0,5),um});
 }finally{c.close();}
}