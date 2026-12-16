import { NextResponse } from "next/server";
import { decryptSecret } from "@/lib/telegram-crypto";
import { dbGet } from "@/lib/telegram-db";
import { RouterOSClient } from "@/lib/routeros-api";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

type Network={id:string;telegram_user_id:number;connection_mode:"direct"|"agent";host?:string|null;port?:number|null;username?:string|null;password_ciphertext?:string|null;protocol:"api"|"api-ssl";tls_verify:boolean;router_os_version?:string|null};
const NETWORK_ID="bbc3c266-f516-4b83-a8ec-219729900869";
const USER_ID=714096234;

export async function GET(){
 const rows=await dbGet<Network>("tg_networks",{id:"eq."+NETWORK_ID,telegram_user_id:"eq."+USER_ID,select:"*",limit:"1"});
 const n=rows[0]; if(!n||n.connection_mode!=="direct"||!n.host||!n.port||!n.username||!n.password_ciphertext) return NextResponse.json({ok:false,error:"network-unavailable"},{status:404});
 const c=new RouterOSClient({host:n.host,port:n.port,username:n.username,password:decryptSecret(n.password_ciphertext),tls:n.protocol==="api-ssl",rejectUnauthorized:n.tls_verify,timeoutMs:45000,maxLifetimeMs:240000});
 try{
  const resource=await c.command("/system/resource/print",["=.proplist=version"]);
  const clock=await c.command("/system/clock/print",["=.proplist=date,time,gmt-offset,time-zone-name"]);
  const sessions=await c.command("/tool/user-manager/session/print",["=.proplist=user,user-ip,from-time,till-time,download,upload"]);
  const sample=sessions.slice(-30).map(x=>({user:x.user||"",ip:x["user-ip"]||"",from:x["from-time"]||"",till:x["till-time"]||"",download:x.download||"",upload:x.upload||""}));
  return NextResponse.json({ok:true,version:resource[0]?.version||n.router_os_version,clock:clock[0]||{},session_count:sessions.length,sample});
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:String(error)},{status:500});}
 finally{c.close();}
}