import {NextRequest,NextResponse} from "next/server";
import {dbGet} from "@/lib/telegram-db"; import {decryptSecret} from "@/lib/telegram-crypto"; import {RouterOSClient} from "@/lib/routeros-api";
export const runtime="nodejs"; export const dynamic="force-dynamic"; export const maxDuration=300;
const KEY="action-preview-owner-191226-x1", OWNER=714096234, CLIENT=5808784528, NID="28973042-35df-43b7-bf58-146feeb69038";
type N={id:string;telegram_user_id:number;label:string;identity?:string;host:string;port:number;username:string;password_ciphertext:string;protocol:"api"|"api-ssl";tls_verify:boolean;connection_mode:string};
const ipn=(s:string)=>s.split(".").reduce((a,x)=>(a*256+Number(x))>>>0,0);
const inside=(ip:string,cidr:string)=>{const [b,p0]=cidr.split("/"),p=Number(p0);if(!b||!Number.isInteger(p))return false;const m=p===0?0:(0xffffffff<<(32-p))>>>0;return (ipn(ip)&m)===(ipn(b)&m)};
const dur=(s:string)=>{let n=0;for(const m of s.matchAll(/(\d+)(w|d|h|m|s)/g)){const v=Number(m[1]);n+=v*({w:604800,d:86400,h:3600,m:60,s:1} as any)[m[2]]}return n};
async function tg(method:string,p:any){const t=process.env.TELEGRAM_BOT_TOKEN;if(!t)throw Error("bot token missing");const r=await fetch("https://api.telegram.org/bot"+t+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(p)});const j=await r.json();if(!j.ok)throw Error(j.description||"telegram failed");return j.result}
export async function GET(req:NextRequest){if(req.nextUrl.searchParams.get("k")!==KEY)return NextResponse.json({ok:false},{status:401});try{
 const n=(await dbGet<N>("tg_networks",{id:"eq."+NID,telegram_user_id:"eq."+CLIENT,select:"*",limit:"1"}))[0];if(!n||n.connection_mode!=="direct")throw Error("network unavailable");
 const c=new RouterOSClient({host:n.host,port:n.port,username:n.username,password:decryptSecret(n.password_ciphertext),tls:n.protocol==="api-ssl",rejectUnauthorized:n.tls_verify,timeoutMs:30000});
 try{
  const [active,vlans,addrs,profiles,resource,ifaces]=await Promise.all([
   c.command("/ip/hotspot/active/print",["=.proplist=user,address,server,uptime,bytes-in,bytes-out"]),
   c.command("/interface/vlan/print",["=.proplist=name,vlan-id,disabled,running"]),
   c.command("/ip/address/print",["=.proplist=address,interface,disabled"]),
   c.command("/tool/user-manager/user/print",["=.proplist=username,actual-profile"]).catch(()=>[]),
   c.command("/system/resource/print",["=.proplist=uptime,version"]),
   c.command("/interface/print",["=.proplist=name,type,running,rx-byte,tx-byte"])
  ]);
  const sessions=await c.command("/tool/user-manager/session/print",["=.proplist=user,user-ip,from-time,till-time,download,upload"]);
  const cidrs=new Map<string,string[]>(); for(const a of addrs){if(a.disabled!=="true"&&a.interface&&a.address){const z=cidrs.get(a.interface)||[];z.push(a.address);cidrs.set(a.interface,z)}}
  const vlanList=vlans.map(v=>({id:Number(v["vlan-id"]),name:v.name||"",cidrs:cidrs.get(v.name||"")||[]})); const profile=new Map(profiles.map(p=>[p.username,p["actual-profile"]||""]));
  const now=Date.now(),uptimeSec=dur(resource[0]?.uptime||"24h"),start=now-uptimeSec*1000; const rows:any[]=[];
  for(const s of sessions){const end=s["till-time"]?Date.parse(String(s["till-time"]).replace(/^(\w{3})\/(\d{2})\/(\d{4}) /,(_,m,d,y)=>m+" "+d+" "+y+" ")):NaN; const st=Date.parse(String(s["from-time"]||"").replace(/^(\w{3})\/(\d{2})\/(\d{4}) /,(_,m,d,y)=>m+" "+d+" "+y+" ")); if(!Number.isFinite(st))continue;if(st>now||(Number.isFinite(end)?end<start:false))continue; const ip=s["user-ip"]||"";const v=vlanList.find(v=>v.cidrs.some(x=>inside(ip,x)));if(!v)continue;rows.push({user:s.user||"",vlan:v.id,profile:profile.get(s.user)||"",down:Number(s.download||0),up:Number(s.upload||0),from:s["from-time"]||"",till:s["till-time"]||""})}
  for(const a of active){const sec=dur(a.uptime||"");const st=now-sec*1000;if(st>now||now<start)continue;const ip=a.address||"";const v=vlanList.find(v=>v.cidrs.some(x=>inside(ip,x)));if(!v)continue; if(!rows.some(x=>x.user===a.user&&x.from&&Math.abs((Date.parse(String(x.from).replace(/^(\w{3})\/(\d{2})\/(\d{4}) /,(_:string,m:string,d:string,y:string)=>m+" "+d+" "+y+" "))||0)-st)<120000))rows.push({user:a.user||"",vlan:v.id,profile:profile.get(a.user)||"",down:Number(a["bytes-out"]||0),up:Number(a["bytes-in"]||0),from:"active "+a.uptime,till:"now"})}
  const by=new Map<number,{down:number,up:number,users:Set<string>,sessions:number}>();for(const x of rows){const q=by.get(x.vlan)||{down:0,up:0,users:new Set<string>(),sessions:0};q.down+=x.down;q.up+=x.up;q.users.add(x.user);q.sessions++;by.set(x.vlan,q)}
  const total=[...by.values()].reduce((a,x)=>a+x.down+x.up,0), down=[...by.values()].reduce((a,x)=>a+x.down,0),up=[...by.values()].reduce((a,x)=>a+x.up,0);const users=new Set(rows.map(x=>x.user));
  const top=[...by.entries()].sort((a,b)=>(b[1].down+b[1].up)-(a[1].down+a[1].up)).slice(0,10).map(([id,x],i)=>`${i+1}. <b>VLAN ${id}</b> — <b>${((x.down+x.up)/1073741824).toFixed(2)} GB</b> • ${x.users.size} كرت • ${x.sessions} جلسة`).join("\n");
  const wan=ifaces.find((x:any)=>x.name==="pppoe-out1"); const wanDown=Number(wan?.["rx-byte"]||0),wanUp=Number(wan?.["tx-byte"]||0),wanTotal=wanDown+wanUp; const gap=wanTotal-total;
  const cardsTop=[...rows.reduce((m:Map<string,{down:number,up:number,vlan:number,sessions:number}>,x:any)=>{const q=m.get(x.user)||{down:0,up:0,vlan:x.vlan,sessions:0};q.down+=x.down;q.up+=x.up;q.sessions++;m.set(x.user,q);return m},new Map())].sort((a:any,b:any)=>(b[1].down+b[1].up)-(a[1].down+a[1].up)).slice(0,20).map((x:any,i:number)=>`${i+1}. <code>${x[0]}</code> • VLAN ${x[1].vlan} • <b>${((x[1].down+x[1].up)/1073741824).toFixed(2)} GB</b> • ${x[1].sessions} جلسة`).join("\n");
  const text=`📊 <b>أكشن نت — كشف منذ آخر إقلاع</b>\n━━━━━━━━━━━━━━━━━━\n⏱ Uptime: <b>${resource[0]?.uptime||"غير معروف"}</b>\n🌐 PPPoE الفعلي: <b>${(wanTotal/1073741824).toFixed(2)} GB</b>\n⬇️ WAN Download: <b>${(wanDown/1073741824).toFixed(2)} GB</b>\n⬆️ WAN Upload: <b>${(wanUp/1073741824).toFixed(2)} GB</b>\n\n🎫 مجموع جلسات الكروت المطابقة: <b>${(total/1073741824).toFixed(2)} GB</b>\n⚠️ الفرق مقابل WAN: <b>${(gap/1073741824).toFixed(2)} GB</b>\n⬇️ Download: <b>${(down/1073741824).toFixed(2)} GB</b>\n⬆️ Upload: <b>${(up/1073741824).toFixed(2)} GB</b>\n🎫 الكروت: <b>${users.size}</b>\n🧾 الجلسات المطابقة: <b>${rows.length}</b>\n🧩 VLANs المستخدمة: <b>${by.size}</b>\n\n🏆 <b>أعلى VLANs</b>\n${top||"لا توجد بيانات مطابقة"}\n\n🎫 <b>أعلى 20 كرت</b>\n${cardsTop||"لا توجد"}\n\nℹ️ المصدر: عداد PPPoE + User Manager + Hotspot Active. التقرير مرسل للاختبار إلى حساب المالك فقط.`;
  const msg=await tg("sendMessage",{chat_id:OWNER,text,parse_mode:"HTML"});
  return NextResponse.json({ok:true,message_id:msg.message_id,chat_id:OWNER,rows:rows.length,cards:users.size,vlans:by.size,total_bytes:total});
 }finally{c.close()}
}catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:String(e)})}}
