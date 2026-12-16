import { NextRequest, NextResponse } from "next/server";
import { decryptSecret } from "@/lib/telegram-crypto";
import { dbGet } from "@/lib/telegram-db";
import { RouterOSClient } from "@/lib/routeros-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Config = { key: string; value: string };
type Network = {
  id: string; telegram_user_id: number; connection_mode: "direct"|"agent";
  host?: string|null; port?: number|null; username?: string|null; password_ciphertext?: string|null;
  protocol: "api"|"api-ssl"; tls_verify: boolean; router_os_version?: string|null;
};

const NETWORK_ID = "bbc3c266-f516-4b83-a8ec-219729900869";
const USER_ID = 714096234;

function clientFor(n: Network) {
  if (n.connection_mode !== "direct" || !n.host || !n.port || !n.username || !n.password_ciphertext) throw new Error("direct credentials unavailable");
  return new RouterOSClient({
    host:n.host, port:n.port, username:n.username, password:decryptSecret(n.password_ciphertext),
    tls:n.protocol==="api-ssl", rejectUnauthorized:n.tls_verify, timeoutMs:45000, maxLifetimeMs:240000,
  });
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") || "";
  const rows = await dbGet<Config>("tg_system_config",{key:"eq.vlan_preview_token",select:"key,value",limit:"1"});
  if (!rows[0]?.value || token !== rows[0].value) return NextResponse.json({ok:false},{status:401});
  const networks = await dbGet<Network>("tg_networks",{id:"eq."+NETWORK_ID,telegram_user_id:"eq."+USER_ID,select:"*",limit:"1"});
  const n=networks[0]; if(!n) return NextResponse.json({ok:false,error:"network-not-found"},{status:404});
  const c=clientFor(n);
  try {
    const resource=await c.command("/system/resource/print",["=.proplist=version"]);
    const clock=await c.command("/system/clock/print",["=.proplist=date,time,gmt-offset,time-zone-name"]);
    const probe=await c.command("/tool/user-manager/session/print",["=.proplist=user,user-ip,from-time,till-time,download,upload"]);
    const compact=probe.slice(-20).map((x)=>({
      user:x.user||"",ip:x["user-ip"]||"",from:x["from-time"]||"",till:x["till-time"]||"",
      download:x.download||"",upload:x.upload||"",
    }));
    return NextResponse.json({ok:true,version:resource[0]?.version||n.router_os_version,clock:clock[0]||{},session_count:probe.length,sample:compact});
  } catch(error) {
    return NextResponse.json({ok:false,error:error instanceof Error?error.message:String(error)},{status:500});
  } finally { c.close(); }
}