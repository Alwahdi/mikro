import React from "react";
import { Document, Font, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

Font.register({
  family: "Amiri",
  fonts: [
    { src: "https://raw.githubusercontent.com/google/fonts/main/ofl/amiri/Amiri-Regular.ttf", fontWeight: 400 },
    { src: "https://raw.githubusercontent.com/google/fonts/main/ofl/amiri/Amiri-Bold.ttf", fontWeight: 700 },
  ],
});
Font.registerHyphenationCallback((word) => [word]);

export type PdfTone = "good" | "warn" | "bad" | "neutral";
export type PdfMetric = { label: string; value: string; tone?: PdfTone };
export type PdfPair = { label: string; value: string };
export type PdfColumn = { key: string; label: string; width?: number };
export type PdfSection =
  | { title: string; pairs: PdfPair[] }
  | { title: string; bullets: string[] }
  | { title: string; columns: PdfColumn[]; rows: Array<Record<string, string>>; note?: string };

export type TelegramPdfReport = {
  title: string;
  subtitle?: string;
  network?: string;
  reportType?: string;
  filenameHint?: string;
  generatedAt?: Date;
  summary?: string;
  metrics?: PdfMetric[];
  sections?: PdfSection[];
};

const C={ink:"#0F172A",muted:"#64748B",line:"#E2E8F0",navy:"#111827",blue:"#0EA5E9",good:"#15803D",goodBg:"#DCFCE7",warn:"#B45309",warnBg:"#FEF3C7",bad:"#B91C1C",badBg:"#FEE2E2",neutral:"#334155",neutralBg:"#E2E8F0"};
const styles=StyleSheet.create({
  page:{fontFamily:"Amiri",fontSize:9.3,color:C.ink,paddingTop:32,paddingBottom:42,paddingHorizontal:32,direction:"rtl",backgroundColor:"#FFFFFF"},
  hero:{backgroundColor:C.navy,borderRadius:10,padding:18,marginBottom:14},
  heroTitle:{color:"#FFFFFF",fontSize:21,fontWeight:700,textAlign:"right"},
  heroSubtitle:{color:"#CBD5E1",fontSize:10,marginTop:3,textAlign:"right"},
  heroMeta:{color:"#7DD3FC",fontSize:8.5,marginTop:9,textAlign:"right"},
  summary:{backgroundColor:"#F0F9FF",borderRightWidth:3,borderRightColor:C.blue,borderRadius:6,padding:10,marginBottom:12,textAlign:"right",lineHeight:1.55},
  metrics:{flexDirection:"row-reverse",flexWrap:"wrap",gap:7,marginBottom:12},
  metric:{width:"31.7%",borderWidth:1,borderColor:C.line,borderRadius:7,padding:9,minHeight:52},
  metricLabel:{fontSize:7.5,color:C.muted,textAlign:"right"},
  metricValue:{fontSize:11.5,fontWeight:700,marginTop:3,textAlign:"right"},
  section:{marginTop:9,marginBottom:6},
  sectionTitleWrap:{borderBottomWidth:1,borderBottomColor:C.line,paddingBottom:5,marginBottom:7,flexDirection:"row-reverse",alignItems:"center"},
  sectionAccent:{width:4,height:15,borderRadius:2,backgroundColor:C.blue,marginLeft:7},
  sectionTitle:{fontSize:12.5,fontWeight:700,textAlign:"right"},
  pairRow:{flexDirection:"row-reverse",borderBottomWidth:0.7,borderBottomColor:C.line,paddingVertical:5},
  pairLabel:{width:"34%",color:C.muted,textAlign:"right",paddingLeft:8},
  pairValue:{width:"66%",fontWeight:700,textAlign:"right"},
  bullet:{marginBottom:5,textAlign:"right",lineHeight:1.55},
  table:{borderWidth:1,borderColor:C.line,borderRadius:6,overflow:"hidden"},
  trHead:{flexDirection:"row-reverse",backgroundColor:C.navy,minHeight:26,alignItems:"center"},
  tr:{flexDirection:"row-reverse",borderTopWidth:0.7,borderTopColor:C.line,minHeight:25,alignItems:"center"},
  th:{color:"#FFFFFF",fontWeight:700,paddingHorizontal:5,paddingVertical:5,textAlign:"right",fontSize:8},
  td:{paddingHorizontal:5,paddingVertical:5,textAlign:"right",fontSize:7.6,lineHeight:1.35},
  tableNote:{marginTop:5,color:C.muted,fontSize:7.5,textAlign:"right"},
  footer:{position:"absolute",bottom:18,left:32,right:32,borderTopWidth:0.7,borderTopColor:C.line,paddingTop:6,flexDirection:"row-reverse",justifyContent:"space-between"},
  footerText:{color:C.muted,fontSize:7.2},
});
function metricColors(tone:PdfTone="neutral"){if(tone==="good")return{backgroundColor:C.goodBg,color:C.good};if(tone==="warn")return{backgroundColor:C.warnBg,color:C.warn};if(tone==="bad")return{backgroundColor:C.badBg,color:C.bad};return{backgroundColor:C.neutralBg,color:C.neutral};}
function SectionView({section}:{section:PdfSection}){return <View style={styles.section}>
  <View style={styles.sectionTitleWrap}><View style={styles.sectionAccent}/><Text style={styles.sectionTitle}>{section.title}</Text></View>
  {"pairs" in section&&section.pairs.map((p,i)=><View style={styles.pairRow} key={i} wrap={false}><Text style={styles.pairLabel}>{p.label}</Text><Text style={styles.pairValue}>{p.value||"-"}</Text></View>)}
  {"bullets" in section&&section.bullets.map((x,i)=><Text style={styles.bullet} key={i}>{i+1}. {x}</Text>)}
  {"columns" in section&&<><View style={styles.table}><View style={styles.trHead} wrap={false}>{section.columns.map(c=><Text key={c.key} style={[styles.th,{flex:c.width||1}]}>{c.label}</Text>)}</View>{section.rows.map((r,ri)=><View style={styles.tr} key={ri} wrap={false}>{section.columns.map(c=><Text key={c.key} style={[styles.td,{flex:c.width||1}]}>{r[c.key]||"-"}</Text>)}</View>)}</View>{section.note?<Text style={styles.tableNote}>{section.note}</Text>:null}</>}
</View>;}
function PdfDocument({report}:{report:TelegramPdfReport}){const generated=report.generatedAt||new Date();const dateText=new Intl.DateTimeFormat("ar-YE",{timeZone:"Asia/Aden",dateStyle:"full",timeStyle:"short"}).format(generated);return <Document title={report.title} author="MikroTik Telegram Assistant" subject={report.reportType||"Network report"} language="ar"><Page size="A4" style={styles.page} wrap>
  <View style={styles.hero} wrap={false}><Text style={styles.heroTitle}>{report.title}</Text>{report.subtitle?<Text style={styles.heroSubtitle}>{report.subtitle}</Text>:null}<Text style={styles.heroMeta}>{report.network?`الشبكة: ${report.network}   |   `:""}وقت التقرير: {dateText}</Text></View>
  {report.summary?<Text style={styles.summary}>{report.summary}</Text>:null}
  {report.metrics?.length?<View style={styles.metrics}>{report.metrics.map((m,i)=>{const c=metricColors(m.tone);return <View key={i} style={[styles.metric,{backgroundColor:c.backgroundColor}]} wrap={false}><Text style={styles.metricLabel}>{m.label}</Text><Text style={[styles.metricValue,{color:c.color}]}>{m.value}</Text></View>;})}</View>:null}
  {report.sections?.map((s,i)=><SectionView section={s} key={i}/>)}
  <View style={styles.footer} fixed><Text style={styles.footerText}>MikroTik Telegram Assistant</Text><Text style={styles.footerText} render={({pageNumber,totalPages})=>`صفحة ${pageNumber} من ${totalPages}`}/></View>
</Page></Document>;}
function token(){const v=process.env.TELEGRAM_BOT_TOKEN;if(!v)throw new Error("TELEGRAM_BOT_TOKEN is missing");return v;}
export function safeReportFilename(v:string){return v.trim().replace(/[^A-Za-z0-9._-]+/g,"-").replace(/-+/g,"-").replace(/^-|-$/g,"").slice(0,90)||"mikrotik-report";}
export async function renderTelegramPdfReport(report:TelegramPdfReport){return renderToBuffer(<PdfDocument report={report}/>);}
export async function sendTelegramPdfReport(chatId:number,report:TelegramPdfReport){const pdf=await renderTelegramPdfReport(report);const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Aden"}).format(report.generatedAt||new Date());const filename=`${safeReportFilename(report.filenameHint||report.reportType||report.title)}-${day}.pdf`;const form=new FormData();form.append("chat_id",String(chatId));form.append("caption",`PDF | ${report.title}${report.network?` | ${report.network}`:""}`);form.append("document",new Blob([new Uint8Array(pdf)],{type:"application/pdf"}),filename);const r=await fetch(`https://api.telegram.org/bot${token()}/sendDocument`,{method:"POST",body:form,cache:"no-store"});const j=await r.json();if(!j.ok)throw new Error(j.description||`Telegram ${r.status}`);return j.result;}
function decodeText(html:string){return html.replace(/<br\s*\/?>/gi,"\n").replace(/<\/p>/gi,"\n").replace(/<[^>]+>/g,"").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu,"").replace(/[━─]{3,}/g,"").replace(/\n{3,}/g,"\n\n").trim();}
export async function sendTelegramTextReportPdf(chatId:number,options:{title:string;network?:string;filenameHint?:string;reportType?:string},htmlText:string){const clean=decodeText(htmlText);const paragraphs=clean.split(/\n\s*\n/).map(x=>x.trim()).filter(Boolean);return sendTelegramPdfReport(chatId,{title:options.title,network:options.network,filenameHint:options.filenameHint,reportType:options.reportType,summary:paragraphs[0]?.slice(0,500),sections:paragraphs.slice(1).map((p,i)=>({title:i===0?"التفاصيل":`قسم ${i+1}`,bullets:p.split("\n").map(x=>x.trim()).filter(Boolean)}))});}
