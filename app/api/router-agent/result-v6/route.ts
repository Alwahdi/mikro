import { NextRequest, NextResponse } from "next/server";
import { POST as v5Result } from "../result-v5/route";
import { authenticateAgent, markAgentSeen } from "@/lib/router-agent";
import { dbGet, dbPatch } from "@/lib/telegram-db";
import {
  processAgentVlanDailyReportResult,
  processAgentVlanUsageResult,
} from "@/lib/telegram-vlan-daily-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Cmd = {
  id: string;
  network_id: string;
  telegram_user_id: number;
  chat_id: number;
  reply_message_id?: number | null;
  kind: string;
  payload?: Record<string, unknown> | null;
  result?: Record<string, unknown> | null;
  status?: string;
};

function parse(raw: string) {
  const out: Record<string, string> = {};
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function esc(value: unknown) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function send(chatId: number, text: string) {
  if (!chatId || chatId <= 0) return;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  try {
    await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 4000),
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
      cache: "no-store",
    });
  } catch {}
}

export async function POST(req: NextRequest) {
  const bodyRequest = req.clone();
  const raw = await bodyRequest.text();
  if (raw.length > 12_000) return new NextResponse("payload too large", { status: 413 });
  const data = parse(raw);
  const commandId = data.id || "";
  if (!commandId) return v5Result(req);

  const commands = await dbGet<Cmd>("tg_agent_commands", {
    id: "eq." + commandId,
    select: "id,network_id,telegram_user_id,chat_id,reply_message_id,kind,payload,result,status",
    limit: "1",
  });
  const command = commands[0];
  if (!command || !["vlan_usage", "vlan_daily_report_data"].includes(command.kind)) {
    return v5Result(req);
  }

  const networkId = req.nextUrl.searchParams.get("network") || "";
  const secret = req.nextUrl.searchParams.get("token") || "";
  if (!networkId || !secret) return new NextResponse("missing credentials", { status: 400 });
  const network = await authenticateAgent(networkId, secret);
  if (!network || command.network_id !== networkId) return new NextResponse("unauthorized", { status: 401 });
  await markAgentSeen(networkId);

  try {
    if (command.kind === "vlan_usage") {
      if (data.status === "chunk") {
        await processAgentVlanUsageResult(
          networkId,
          { ...data, status: "ok" },
          String(command.payload?.time_zone || "Asia/Aden"),
        );
        return NextResponse.json({ ok: true, accepted: "chunk" });
      }
      if (data.status !== "ok") {
        await dbPatch("tg_agent_commands", {
          status: "error",
          error: data.error || "agent-vlan-usage-failed",
          result: data,
          completed_at: new Date().toISOString(),
        }, { id: "eq." + command.id });
        return NextResponse.json({ ok: true, accepted: "error" });
      }
      await dbPatch("tg_agent_commands", {
        status: "success",
        error: null,
        result: { status: "ok", total: data.total || null, parts: data.parts || null },
        completed_at: new Date().toISOString(),
      }, { id: "eq." + command.id });
      return NextResponse.json({ ok: true, accepted: "done" });
    }

    if (data.status === "profilechunk") {
      const current = (await dbGet<Cmd>("tg_agent_commands", {
        id: "eq." + command.id,
        select: "id,result",
        limit: "1",
      }))[0];
      const previous = String(current?.result?.profiles || "");
      const incoming = String(data.items || "");
      const combined = previous && incoming ? previous + ";" + incoming : previous || incoming;
      if (combined.length > 256_000) throw new Error("agent-report-profile-aggregate-too-large");
      await dbPatch("tg_agent_commands", {
        result: {
          ...(current?.result || {}),
          status: "collecting",
          profiles: combined,
          profile_last_part: Number(data.part || 0),
          updated_at: new Date().toISOString(),
        },
      }, { id: "eq." + command.id });
      return NextResponse.json({ ok: true, accepted: "profilechunk" });
    }

    if (data.status === "chunk") {
      const current = (await dbGet<Cmd>("tg_agent_commands", {
        id: "eq." + command.id,
        select: "id,result",
        limit: "1",
      }))[0];
      const previous = String(current?.result?.sessions || "");
      const incoming = String(data.items || "");
      const combined = previous && incoming ? previous + ";" + incoming : previous || incoming;
      // The cloud database can safely hold a larger aggregate even though each
      // RouterOS variable/HTTP chunk stays below the old RouterOS limit.
      if (combined.length > 512_000) throw new Error("agent-report-session-aggregate-too-large");
      await dbPatch("tg_agent_commands", {
        result: {
          ...(current?.result || {}),
          status: "collecting",
          sessions: combined,
          last_part: Number(data.part || 0),
          updated_at: new Date().toISOString(),
        },
      }, { id: "eq." + command.id });
      return NextResponse.json({ ok: true, accepted: "chunk" });
    }

    if (data.status !== "ok") {
      await dbPatch("tg_agent_commands", {
        status: "error",
        error: data.error || "agent-vlan-daily-report-failed",
        result: data,
        completed_at: new Date().toISOString(),
      }, { id: "eq." + command.id });
      await send(command.chat_id, "🔴 تعذر تجهيز تقرير VLAN عبر Agent.\n<code>" + esc(data.error || "agent-report-failed") + "</code>");
      return NextResponse.json({ ok: true, accepted: "error" });
    }

    const current = (await dbGet<Cmd>("tg_agent_commands", {
      id: "eq." + command.id,
      select: "id,network_id,telegram_user_id,chat_id,reply_message_id,kind,payload,result,status",
      limit: "1",
    }))[0] || command;
    const aggregate = String(current.result?.sessions || "");
    const profileAggregate = String(current.result?.profiles || "");
    const merged = {
      ...data,
      status: "ok",
      sessions: aggregate,
      profiles: profileAggregate,
    };
    await processAgentVlanDailyReportResult(current, merged);
    await dbPatch("tg_agent_commands", {
      status: "success",
      error: null,
      result: {
        status: "ok",
        total_sessions: data.total_sessions || null,
        parts: data.parts || null,
        profile_parts: data.profile_parts || null,
        session_truncated: data.session_truncated || "0",
        delivered: true,
      },
      completed_at: new Date().toISOString(),
    }, { id: "eq." + command.id });
    return NextResponse.json({ ok: true, accepted: "done" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await dbPatch("tg_agent_commands", {
      status: "error",
      error: message.slice(0, 500),
      completed_at: new Date().toISOString(),
    }, { id: "eq." + command.id });
    await send(command.chat_id, "🔴 تعذر إكمال تقرير VLAN عبر Agent.\n<code>" + esc(message.slice(0, 500)) + "</code>");
    return NextResponse.json({ ok: false, error: "processing-failed" }, { status: 500 });
  }
}
