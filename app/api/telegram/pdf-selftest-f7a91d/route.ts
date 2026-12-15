import { NextRequest, NextResponse } from "next/server";
import { renderTelegramPdfReport, sendTelegramPdfReport } from "@/lib/telegram-pdf-report";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;

const sample={
  title:"تقرير اختبار PDF",
  subtitle:"اختبار تنسيق التقارير العربية من بوت MikroTik",
  network:"PRONET",
  reportType:"pdf-selftest",
  filenameHint:"PRONET-pdf-selftest",
  summary:"هذا تقرير تجريبي للتأكد من اتجاه RTL والخط العربي والجداول وترقيم الصفحات قبل اعتماد تنسيق PDF في البوت.",
  metrics:[
    {label:"الإنترنت",value:"يعمل",tone:"good" as const},
    {label:"المتصلون",value:"58",tone:"neutral" as const},
    {label:"Packet loss",value:"0%",tone:"good" as const},
    {label:"CPU",value:"14%",tone:"good" as const},
    {label:"RAM",value:"37%",tone:"good" as const},
    {label:"RouterOS",value:"6.49.21",tone:"neutral" as const},
  ],
  sections:[
    {title:"ملخص الشبكة",pairs:[{label:"الراوتر",value:"PRONET"},{label:"Uptime",value:"12d 04:18:22"},{label:"طريقة الاتصال",value:"Direct API"}]},
    {title:"ملاحظات الفحص",bullets:["الاتصال بالإنترنت مستقر وقت الفحص.","موارد الراوتر ضمن المعدلات الطبيعية.","لا توجد ملاحظة حرجة في العينة التجريبية."]},
    {title:"عينة المستخدمين",columns:[{key:"n",label:"#",width:.5},{key:"user",label:"المستخدم",width:2.3},{key:"ip",label:"IP",width:1.8},{key:"vlan",label:"VLAN",width:1.2},{key:"uptime",label:"المدة",width:1.5}],rows:Array.from({length:26},(_,i)=>({n:String(i+1),user:i===2?"AB-12_X":`user-${1000+i}`,ip:`172.18.202.${20+i}`,vlan:"202",uptime:`${i+1}h ${i%6}m`}))}
  ],
};

export async function GET(req:NextRequest){
  if(req.nextUrl.searchParams.get("send")==="1"){
    await sendTelegramPdfReport(714096234,sample);
    return NextResponse.json({ok:true,sent:true});
  }
  const bytes=await renderTelegramPdfReport(sample);
  return new NextResponse(new Uint8Array(bytes),{headers:{"content-type":"application/pdf","content-disposition":"inline; filename=pdf-selftest.pdf"}});
}