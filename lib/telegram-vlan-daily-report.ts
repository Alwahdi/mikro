import { decryptSecret } from "./telegram-crypto";
import { dbGet, dbInsert, dbPatch, dbUpsert } from "./telegram-db";
import { RouterOSClient } from "./routeros-api";
import { agentInstallCommand } from "./router-agent";
import type { TgUpdate } from "./telegram-extra";
import type { ScheduleSpec } from "./telegram-nlu-pro";

const GIB = 1073741824;
const DEFAULT_TIMEZONE = "Asia/Aden";
const DEFAULT_HOUR = 23;
const DEFAULT_MINUTE = 55;
const SAMPLE_INTERVAL_MS = 14.5 * 60_000;

export type VlanReportTask = {
  id: string;
  telegram_user_id: number;
  network_id: string;
  task_type: string;
  payload: Record<string, unknown>;
  timezone?: string | null;
  next_run_at?: string | null;
  enabled: boolean;
};

type BotUser = { telegram_user_id: number; active_network_id?: string | null };
type Network = {
  id: string;
  telegram_user_id: number;
  label: string;
  identity?: string | null;
  router_os_version?: string | null;
  connection_mode: "direct" | "agent";
  host?: string | null;
  port?: number | null;
  username?: string | null;
  password_ciphertext?: string | null;
  protocol: "api" | "api-ssl";
  tls_verify: boolean;
  agent_last_seen_at?: string | null;
  agent_version?: number | null;
  agent_secret_ciphertext?: string | null;
};

type CounterSnapshot = {
  vlan_id: number;
  vlan_name: string;
  disabled: boolean;
  running: boolean;
  rx_bytes: number;
  tx_bytes: number;
  subnet_cidrs: string;
};

type UsageState = {
  network_id: string;
  vlan_id: number;
  vlan_name: string;
  day_key: string;
  disabled: boolean;
  running: boolean;
  last_rx_bytes: number;
  last_tx_bytes: number;
  day_rx_bytes: number;
  day_tx_bytes: number;
  sample_count: number;
  reset_count: number;
  first_sample_at: string;
  last_sample_at: string;
  subnet_cidrs?: string | null;
};

type UsageDaily = {
  network_id: string;
  day_key: string;
  vlan_id: number;
  vlan_name: string;
  disabled: boolean;
  running: boolean;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
  sample_count: number;
  reset_count: number;
  cards_count: number;
  sessions_count: number;
  first_sample_at?: string | null;
  last_sample_at?: string | null;
  subnet_cidrs?: string | null;
};

type CardUsage = {
  vlan_id: number;
  username: string;
  profile?: string | null;
  download_bytes: number;
  upload_bytes: number;
  total_bytes: number;
  session_count: number;
  first_session: string;
  last_session: string;
};

type AgentCommand = {
  id: string;
  network_id: string;
  telegram_user_id: number;
  chat_id: number;
  reply_message_id?: number | null;
  kind: string;
  payload?: Record<string, unknown> | null;
};

type ZoneParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function botToken() {
  const value = process.env.TELEGRAM_BOT_TOKEN;
  if (!value) throw new Error("TELEGRAM_BOT_TOKEN missing");
  return value;
}

async function telegram(method: string, payload: Record<string, unknown>) {
  const response = await fetch("https://api.telegram.org/bot" + botToken() + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const json = await response.json();
  if (!json.ok) throw new Error(json.description || "Telegram " + response.status);
  return json.result;
}

async function send(chatId: number, text: string, reply_markup?: unknown) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4050),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup,
  });
}

async function edit(chatId: number, messageId: number, text: string, reply_markup?: unknown) {
  try {
    return await telegram("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: text.slice(0, 4050),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup,
    });
  } catch {
    return send(chatId, text, reply_markup);
  }
}

async function answerCallback(id: string, text?: string) {
  try { await telegram("answerCallbackQuery", { callback_query_id: id, text }); } catch {}
}

async function sendCsv(chatId: number, filename: string, csv: string, caption: string) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", caption.slice(0, 1000));
  form.append("parse_mode", "HTML");
  form.append("document", new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }), filename);
  const response = await fetch("https://api.telegram.org/bot" + botToken() + "/sendDocument", {
    method: "POST",
    body: form,
    cache: "no-store",
  });
  const json = await response.json();
  if (!json.ok) throw new Error(json.description || "Telegram " + response.status);
  return json.result;
}

async function sendTextDocument(chatId: number, filename: string, text: string, caption: string) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", caption.slice(0, 1000));
  form.append("parse_mode", "HTML");
  form.append("document", new Blob(["\ufeff" + text], { type: "text/plain;charset=utf-8" }), filename);
  const response = await fetch("https://api.telegram.org/bot" + botToken() + "/sendDocument", {
    method: "POST",
    body: form,
    cache: "no-store",
  });
  const json = await response.json();
  if (!json.ok) throw new Error(json.description || "Telegram " + response.status);
  return json.result;
}

function esc(value: unknown) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function clientFor(network: Network) {
  if (
    network.connection_mode !== "direct" ||
    !network.host ||
    !network.port ||
    !network.username ||
    !network.password_ciphertext
  ) throw new Error("Direct API credentials are incomplete");
  return new RouterOSClient({
    host: network.host,
    port: network.port,
    username: network.username,
    password: decryptSecret(network.password_ciphertext),
    tls: network.protocol === "api-ssl",
    rejectUnauthorized: network.tls_verify,
    timeoutMs: 30000,
  });
}

function zoneParts(date: Date, timeZone: string): ZoneParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map = new Map(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(map.get("year")),
    month: Number(map.get("month")),
    day: Number(map.get("day")),
    hour: Number(map.get("hour")),
    minute: Number(map.get("minute")),
    second: Number(map.get("second")),
  };
}

function zoneOffsetMs(date: Date, timeZone: string) {
  const p = zoneParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - date.getTime();
}

function localToUtc(parts: Omit<ZoneParts, "second"> & { second?: number }, timeZone: string) {
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second || 0);
  let candidate = new Date(wall);
  for (let i = 0; i < 3; i++) candidate = new Date(wall - zoneOffsetMs(candidate, timeZone));
  return candidate;
}

function addLocalDay(parts: ZoneParts) {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function validTimeZone(value: string) {
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date()); return true; } catch { return false; }
}

export function vlanReportDayKey(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const p = zoneParts(date, validTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE);
  return String(p.year).padStart(4, "0") + "-" + String(p.month).padStart(2, "0") + "-" + String(p.day).padStart(2, "0");
}

export function nextVlanReportRun(
  spec: ScheduleSpec | undefined,
  timeZone = DEFAULT_TIMEZONE,
  from = new Date(),
) {
  const tz = validTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  if (!spec || spec.kind !== "daily") {
    spec = { kind: "daily", hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE, text: "تقرير VLAN اليومي" };
  }
  const p = zoneParts(from, tz);
  let candidate = localToUtc({ year: p.year, month: p.month, day: p.day, hour: spec.hour, minute: spec.minute }, tz);
  if (candidate.getTime() <= from.getTime() + 5000) {
    const next = addLocalDay(p);
    candidate = localToUtc({ ...next, hour: spec.hour, minute: spec.minute }, tz);
  }
  return candidate;
}

function currentDayStart(timeZone: string, now = new Date()) {
  const p = zoneParts(now, timeZone);
  return localToUtc({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0 }, timeZone);
}

async function exactNetwork(userId: number, networkId: string) {
  return (await dbGet<Network>("tg_networks", {
    id: "eq." + networkId,
    telegram_user_id: "eq." + userId,
    select: "*",
    limit: "1",
  }))[0] ?? null;
}

async function activeContext(userId: number) {
  const user = (await dbGet<BotUser>("tg_users", {
    telegram_user_id: "eq." + userId,
    select: "telegram_user_id,active_network_id",
    limit: "1",
  }))[0];
  if (!user?.active_network_id) return null;
  const network = await exactNetwork(userId, user.active_network_id);
  return network ? { user, network } : null;
}

function ipv4ToInt(ip: string) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function ipInCidr(ip: string, cidr: string) {
  const [base, prefixRaw] = cidr.split("/");
  const address = ipv4ToInt(ip);
  const network = ipv4ToInt(base || "");
  const prefix = Number(prefixRaw);
  if (address == null || network == null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (address & mask) === (network & mask);
}

function findVlanForIp(ip: string, states: UsageState[]) {
  let best: { vlan: UsageState; prefix: number } | null = null;
  for (const state of states) {
    for (const cidr of String(state.subnet_cidrs || "").split("|").filter(Boolean)) {
      const prefix = Number(cidr.split("/")[1] || 0);
      if (ipInCidr(ip, cidr) && (!best || prefix > best.prefix)) best = { vlan: state, prefix };
    }
  }
  return best?.vlan ?? null;
}

async function readDirectSnapshot(network: Network): Promise<CounterSnapshot[]> {
  const client = clientFor(network);
  try {
    const vlans = await client.command("/interface/vlan/print", [
      "=.proplist=name,vlan-id,disabled,running",
    ]);
    const interfaces = await client.command("/interface/print", [
      "=.proplist=name,rx-byte,tx-byte,disabled,running",
    ]);
    let addresses: Record<string, string>[] = [];
    try {
      addresses = await client.command("/ip/address/print", [
        "=.proplist=address,interface,disabled",
      ]);
    } catch {}
    const byName = new Map(interfaces.map((row) => [row.name, row]));
    const cidrs = new Map<string, string[]>();
    for (const row of addresses) {
      if (!row.interface || !row.address || row.disabled === "true" || !row.address.includes("/")) continue;
      const list = cidrs.get(row.interface) || [];
      list.push(row.address);
      cidrs.set(row.interface, list);
    }
    return vlans
      .map((vlan) => {
        const id = Number(vlan["vlan-id"] || 0);
        if (!Number.isInteger(id) || id < 1 || id > 4094) return null;
        const stats = byName.get(vlan.name || "") || {};
        return {
          vlan_id: id,
          vlan_name: vlan.name || "VLAN " + id,
          disabled: vlan.disabled === "true",
          running: vlan.running !== "false" && stats.running !== "false",
          rx_bytes: Math.max(0, Number(stats["rx-byte"] || 0)),
          tx_bytes: Math.max(0, Number(stats["tx-byte"] || 0)),
          subnet_cidrs: (cidrs.get(vlan.name || "") || []).join("|"),
        } satisfies CounterSnapshot;
      })
      .filter((row): row is CounterSnapshot => Boolean(row));
  } finally {
    client.close();
  }
}

async function upsertChunks(table: string, rows: Record<string, unknown>[], conflict: string) {
  for (let i = 0; i < rows.length; i += 250) {
    await dbUpsert(table, rows.slice(i, i + 250), conflict);
  }
}

export async function applyVlanCounterSnapshot(
  networkId: string,
  snapshot: CounterSnapshot[],
  timeZone = DEFAULT_TIMEZONE,
  at = new Date(),
) {
  if (!snapshot.length) return { sampled: 0, day_key: vlanReportDayKey(at, timeZone) };
  const dayKey = vlanReportDayKey(at, timeZone);
  const previous = await dbGet<UsageState>("tg_vlan_usage_state", {
    network_id: "eq." + networkId,
    select: "*",
    limit: "5000",
  });
  const old = new Map(previous.map((row) => [row.vlan_id, row]));
  const stateRows: Record<string, unknown>[] = [];
  const dailyRows: Record<string, unknown>[] = [];
  const now = at.toISOString();

  for (const current of snapshot) {
    const prev = old.get(current.vlan_id);
    const sameDay = prev?.day_key === dayKey;
    const rxDelta = sameDay
      ? (current.rx_bytes >= Number(prev?.last_rx_bytes || 0) ? current.rx_bytes - Number(prev?.last_rx_bytes || 0) : current.rx_bytes)
      : 0;
    const txDelta = sameDay
      ? (current.tx_bytes >= Number(prev?.last_tx_bytes || 0) ? current.tx_bytes - Number(prev?.last_tx_bytes || 0) : current.tx_bytes)
      : 0;
    const reset = sameDay && (
      current.rx_bytes < Number(prev?.last_rx_bytes || 0) ||
      current.tx_bytes < Number(prev?.last_tx_bytes || 0)
    );
    const dayRx = sameDay ? Number(prev?.day_rx_bytes || 0) + rxDelta : 0;
    const dayTx = sameDay ? Number(prev?.day_tx_bytes || 0) + txDelta : 0;
    const firstSample = sameDay ? (prev?.first_sample_at || now) : now;
    const samples = sameDay ? Number(prev?.sample_count || 0) + 1 : 1;
    const resets = sameDay ? Number(prev?.reset_count || 0) + (reset ? 1 : 0) : 0;

    stateRows.push({
      network_id: networkId,
      vlan_id: current.vlan_id,
      vlan_name: current.vlan_name,
      day_key: dayKey,
      disabled: current.disabled,
      running: current.running,
      last_rx_bytes: Math.trunc(current.rx_bytes),
      last_tx_bytes: Math.trunc(current.tx_bytes),
      day_rx_bytes: Math.trunc(dayRx),
      day_tx_bytes: Math.trunc(dayTx),
      sample_count: samples,
      reset_count: resets,
      first_sample_at: firstSample,
      last_sample_at: now,
      subnet_cidrs: current.subnet_cidrs,
      updated_at: now,
    });
    dailyRows.push({
      network_id: networkId,
      day_key: dayKey,
      vlan_id: current.vlan_id,
      vlan_name: current.vlan_name,
      disabled: current.disabled,
      running: current.running,
      rx_bytes: Math.trunc(dayRx),
      tx_bytes: Math.trunc(dayTx),
      total_bytes: Math.trunc(dayRx + dayTx),
      sample_count: samples,
      reset_count: resets,
      cards_count: 0,
      sessions_count: 0,
      first_sample_at: firstSample,
      last_sample_at: now,
      subnet_cidrs: current.subnet_cidrs,
      source: "counter-delta",
      finalized_at: now,
      updated_at: now,
    });
  }
  await upsertChunks("tg_vlan_usage_state", stateRows, "network_id,vlan_id");
  // Preserve cards/session counts already calculated by a report today.
  const existingDaily = await dbGet<UsageDaily>("tg_vlan_usage_daily", {
    network_id: "eq." + networkId,
    day_key: "eq." + dayKey,
    select: "vlan_id,cards_count,sessions_count",
    limit: "5000",
  });
  const counts = new Map(existingDaily.map((row) => [row.vlan_id, row]));
  for (const row of dailyRows) {
    const saved = counts.get(Number(row.vlan_id));
    if (saved) {
      row.cards_count = Number(saved.cards_count || 0);
      row.sessions_count = Number(saved.sessions_count || 0);
    }
  }
  await upsertChunks("tg_vlan_usage_daily", dailyRows, "network_id,day_key,vlan_id");
  return { sampled: snapshot.length, day_key: dayKey };
}

const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];

function majorVersion(version?: string | null) {
  return Number(/^(\d+)/.exec(version || "")?.[1] || 0);
}

function parseOffsetMinutes(raw?: string) {
  const value = String(raw || "").trim();
  const hhmm = /^([+-]?)(\d{1,2}):(\d{2})$/.exec(value);
  if (hhmm) {
    const sign = hhmm[1] === "-" ? -1 : 1;
    return sign * (Number(hhmm[2]) * 60 + Number(hhmm[3]));
  }
  if (/^[+-]?\d+$/.test(value)) {
    const seconds = Number(value);
    if (Math.abs(seconds) <= 86400) return Math.trunc(seconds / 60);
  }
  return 0;
}

function parseClockDay(value: string) {
  const old = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/(\d{1,2})\/(\d{4})$/i.exec(value);
  if (old) return { style: "old" as const, date: new Date(Date.UTC(Number(old[3]), months.indexOf(old[1].toLowerCase()), Number(old[2]))) };
  const modern = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (modern) return { style: "modern" as const, date: new Date(Date.UTC(Number(modern[1]), Number(modern[2]) - 1, Number(modern[3]))) };
  throw new Error("Unsupported RouterOS date format: " + value);
}

function formatRouterDay(date: Date, style: "old" | "modern") {
  if (style === "modern") {
    return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0") + "-" + String(date.getUTCDate()).padStart(2, "0");
  }
  return months[date.getUTCMonth()] + "/" + String(date.getUTCDate()).padStart(2, "0") + "/" + date.getUTCFullYear();
}

function sessionDayKey(value: string) {
  const old = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/(\d{1,2})\/(\d{4})/i.exec(value);
  if (old) return old[3] + "-" + String(months.indexOf(old[1].toLowerCase()) + 1).padStart(2, "0") + "-" + String(Number(old[2])).padStart(2, "0");
  const modern = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return modern?.[1] || "";
}


function dayKeyDate(dayKey: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) throw new Error("Invalid report day: " + dayKey);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function parseRouterWallTime(value: string) {
  const old = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})/i.exec(value);
  if (old) return Date.UTC(Number(old[3]), months.indexOf(old[1].toLowerCase()), Number(old[2]), Number(old[4]), Number(old[5]), Number(old[6]));
  const modern = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2}):(\d{2})/.exec(value);
  if (modern) return Date.UTC(Number(modern[1]), Number(modern[2]) - 1, Number(modern[3]), Number(modern[4]), Number(modern[5]), Number(modern[6]));
  return null;
}

function completedDayKey(timeZone: string, now = new Date()) {
  const p = zoneParts(now, timeZone);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
  return String(d.getUTCFullYear()) + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
}

function reportDayBounds(dayKey: string, timeZone: string) {
  const d = dayKeyDate(dayKey);
  const start = localToUtc({ year:d.getUTCFullYear(), month:d.getUTCMonth()+1, day:d.getUTCDate(), hour:0, minute:0 }, timeZone);
  const n = new Date(d.getTime()+86400000);
  const end = localToUtc({ year:n.getUTCFullYear(), month:n.getUTCMonth()+1, day:n.getUTCDate(), hour:0, minute:0 }, timeZone);
  return { start, end };
}

async function readDirectProfileMap(client: RouterOSClient, version: string) {
  const profiles = new Map<string, string>();
  try {
    if (majorVersion(version) >= 7) {
      const rows = await client.command("/user-manager/user-profile/print", [
        "=.proplist=user,profile,state",
      ]);
      // Prefer active/running assignments, but retain a usable profile even when
      // a RouterOS build exposes a different state vocabulary.
      for (const row of rows) {
        const user = String(row.user || "").trim();
        const profile = String(row.profile || "").trim();
        if (!user || !profile) continue;
        const state = String(row.state || "").toLowerCase();
        if (!profiles.has(user) || state.includes("active") || state.includes("running")) {
          profiles.set(user, profile);
        }
      }
    } else {
      const rows = await client.command("/tool/user-manager/user/print", [
        "=.proplist=username,actual-profile",
      ]);
      for (const row of rows) {
        const user = String(row.username || "").trim();
        const profile = String(row["actual-profile"] || "").trim();
        if (user && profile) profiles.set(user, profile);
      }
    }
  } catch {
    // Profiles are enrichment only. A report must still be delivered when a
    // RouterOS/User Manager build does not expose profile data.
  }
  return profiles;
}

function parseAgentProfiles(raw: string) {
  const profiles = new Map<string, string>();
  for (const item of String(raw || "").split(";").filter(Boolean)) {
    const [username, profile, stateRaw] = item.split("~");
    const user = String(username || "").trim();
    const value = String(profile || "").trim();
    if (!user || !value) continue;
    const state = String(stateRaw || "").toLowerCase();
    if (!profiles.has(user) || state.includes("active") || state.includes("running")) {
      profiles.set(user, value);
    }
  }
  return profiles;
}

async function readDirectCards(network: Network, states: UsageState[], requestedDayKey?: string) {
  const client = clientFor(network);
  try {
    const resource = await client.command("/system/resource/print", ["=.proplist=version"]);
    const version = resource[0]?.version || network.router_os_version || "";
    const clock = await client.command("/system/clock/print", ["=.proplist=date,time,gmt-offset,time-zone-name"]);
    const clockDate = clock[0]?.date || "";
    const routerToday = parseClockDay(clockDate);
    const reportDate = requestedDayKey ? dayKeyDate(requestedDayKey) : routerToday.date;
    const previous = new Date(reportDate.getTime() - 86400000);
    const tomorrow = new Date(reportDate.getTime() + 86400000);
    const reportRouter = formatRouterDay(reportDate, routerToday.style);
    const previousRouter = formatRouterDay(previous, routerToday.style);
    const tomorrowRouter = formatRouterDay(tomorrow, routerToday.style);
    const reportDayKey = sessionDayKey(reportRouter);
    const dayStartWall = Date.UTC(reportDate.getUTCFullYear(), reportDate.getUTCMonth(), reportDate.getUTCDate());
    const dayEndWall = dayStartWall + 86400000;
    const v7 = majorVersion(version) >= 7;
    const path = v7 ? "/user-manager/session/print" : "/tool/user-manager/session/print";
    const timeField = v7 ? "started" : "from-time";
    const proplist = v7
      ? "=.proplist=user,user-address,started,ended,download,upload"
      : "=.proplist=user,user-ip,from-time,till-time,download,upload";
    let sessions: Record<string, string>[] = [];
    try {
      sessions = await client.command(path, [
        proplist,
        "?>" + timeField + "=" + previousRouter + " 00:00:00",
        "?<" + timeField + "=" + tomorrowRouter + " 00:00:00",
      ]);
    } catch (error) {
      console.error("VLAN report User Manager filtered read failed", network.id, reportDayKey, error);
      return {
        cards: [] as CardUsage[],
        unmapped: 0,
        considered: 0,
        cross_midnight: 0,
        source: "عدادات VLAN فقط (تعذر قراءة User Manager للفترة المطلوبة)",
        router_date: clockDate,
        offset_minutes: parseOffsetMinutes(clock[0]?.["gmt-offset"]),
      };
    }

    console.log("VLAN report sessions", network.id, reportDayKey, "raw", sessions.length);
    const profiles = await readDirectProfileMap(client, version);
    const aggregated = new Map<string, CardUsage>();
    let unmapped = 0;
    let considered = 0;
    let crossMidnight = 0;
    for (const row of sessions) {
      const username = row.user || "";
      const started = v7 ? row.started || "" : row["from-time"] || "";
      const ended = v7 ? row.ended || "" : row["till-time"] || "";
      if (!username || !started) continue;
      const startWall = parseRouterWallTime(started);
      const endWall = ended ? parseRouterWallTime(ended) : null;
      if (startWall == null) continue;
      const overlaps = startWall < dayEndWall && (endWall == null || endWall >= dayStartWall);
      if (!overlaps) continue;
      considered++;
      if (startWall < dayStartWall || (endWall != null && endWall > dayEndWall)) crossMidnight++;
      const ip = v7 ? row["user-address"] || "" : row["user-ip"] || "";
      const vlan = findVlanForIp(ip, states);
      if (!vlan) { unmapped++; continue; }
      const down = Math.max(0, Number(row.download || 0));
      const up = Math.max(0, Number(row.upload || 0));
      const key = vlan.vlan_id + "\u0000" + username;
      const current = aggregated.get(key);
      if (!current) {
        aggregated.set(key, {
          vlan_id: vlan.vlan_id,
          username,
          profile: profiles.get(username) || null,
          download_bytes: down,
          upload_bytes: up,
          total_bytes: down + up,
          session_count: 1,
          first_session: started,
          last_session: started,
        });
      } else {
        if (!current.profile) current.profile = profiles.get(username) || null;
        current.download_bytes += down;
        current.upload_bytes += up;
        current.total_bytes += down + up;
        current.session_count += 1;
        if (started < current.first_session) current.first_session = started;
        if (started > current.last_session) current.last_session = started;
      }
    }
    console.log("VLAN report sessions matched", network.id, reportDayKey, considered, "mapped cards", aggregated.size, "unmapped", unmapped, "cross", crossMidnight);
    return {
      cards: [...aggregated.values()],
      unmapped,
      considered,
      cross_midnight: crossMidnight,
      source: v7 ? "User Manager v7" : "User Manager v6",
      router_date: clockDate,
      offset_minutes: parseOffsetMinutes(clock[0]?.["gmt-offset"]),
    };
  } finally {
    client.close();
  }
}

function parseAgentSessions(data: Record<string, string>, states: UsageState[]) {
  const profiles = parseAgentProfiles(String(data.profiles || ""));
  const aggregated = new Map<string, CardUsage>();
  let unmapped = 0;
  let considered = 0;
  for (const item of String(data.sessions || "").split(";").filter(Boolean)) {
    const [username, ip, downRaw, upRaw, started] = item.split("~");
    if (!username) continue;
    considered++;
    const vlan = findVlanForIp(ip || "", states);
    if (!vlan) { unmapped++; continue; }
    const down = Math.max(0, Number(downRaw || 0));
    const up = Math.max(0, Number(upRaw || 0));
    const key = vlan.vlan_id + "\u0000" + username;
    const current = aggregated.get(key);
    if (!current) {
      aggregated.set(key, {
        vlan_id: vlan.vlan_id,
        username,
        profile: profiles.get(username) || null,
        download_bytes: down,
        upload_bytes: up,
        total_bytes: down + up,
        session_count: 1,
        first_session: started || "",
        last_session: started || "",
      });
    } else {
      if (!current.profile) current.profile = profiles.get(username) || null;
      current.download_bytes += down;
      current.upload_bytes += up;
      current.total_bytes += down + up;
      current.session_count++;
      if (started && (!current.first_session || started < current.first_session)) current.first_session = started;
      if (started && started > current.last_session) current.last_session = started;
    }
  }
  return { cards: [...aggregated.values()], unmapped, considered };
}

async function persistCardUsage(networkId: string, dayKey: string, cards: CardUsage[]) {
  const now = new Date().toISOString();
  if (cards.length) {
    await upsertChunks(
      "tg_vlan_card_daily",
      cards.map((card) => ({
        network_id: networkId,
        day_key: dayKey,
        vlan_id: card.vlan_id,
        username: card.username,
        profile: card.profile || null,
        download_bytes: Math.trunc(card.download_bytes),
        upload_bytes: Math.trunc(card.upload_bytes),
        total_bytes: Math.trunc(card.total_bytes),
        session_count: card.session_count,
        first_session: card.first_session || null,
        last_session: card.last_session || null,
        updated_at: now,
      })),
      "network_id,day_key,vlan_id,username",
    );
  }

  const byVlan = new Map<number, { cards: Set<string>; sessions: number }>();
  for (const card of cards) {
    const x = byVlan.get(card.vlan_id) || { cards: new Set<string>(), sessions: 0 };
    x.cards.add(card.username);
    x.sessions += card.session_count;
    byVlan.set(card.vlan_id, x);
  }
  const daily = await dbGet<UsageDaily>("tg_vlan_usage_daily", {
    network_id: "eq." + networkId,
    day_key: "eq." + dayKey,
    select: "*",
    limit: "5000",
  });
  if (daily.length) {
    await upsertChunks(
      "tg_vlan_usage_daily",
      daily.map((row) => {
        const stat = byVlan.get(row.vlan_id);
        return {
          ...row,
          cards_count: stat?.cards.size || 0,
          sessions_count: stat?.sessions || 0,
          updated_at: now,
        };
      }),
      "network_id,day_key,vlan_id",
    );
  }
}

function csvCell(value: unknown) {
  const s = String(value ?? "");
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function pct(value: number) {
  if (!Number.isFinite(value)) return "-";
  return (value >= 0 ? "+" : "") + value.toFixed(0) + "%";
}

function formatGb(bytes: number) {
  return (Math.max(0, Number(bytes || 0)) / GIB).toFixed(2);
}

async function buildAndSendReport(
  chatId: number,
  network: Network,
  timeZone: string,
  cards: CardUsage[],
  unmapped: number,
  sessionSource: string,
  agentTruncated = false,
) {
  const dayKey = vlanReportDayKey(new Date(), timeZone);
  await persistCardUsage(network.id, dayKey, cards);
  const current = await dbGet<UsageDaily>("tg_vlan_usage_daily", {
    network_id: "eq." + network.id,
    day_key: "eq." + dayKey,
    select: "*",
    order: "vlan_id.asc",
    limit: "5000",
  });
  if (!current.length) throw new Error("لا توجد عينات VLAN لليوم بعد. سيتم جمع أول عينة ثم يمكنك طلب التقرير مرة أخرى.");

  const history = await dbGet<UsageDaily>("tg_vlan_usage_daily", {
    network_id: "eq." + network.id,
    day_key: "lt." + dayKey,
    select: "day_key,vlan_id,total_bytes",
    order: "day_key.desc",
    limit: "10000",
  });
  const histByVlan = new Map<number, Map<string, number>>();
  for (const row of history) {
    let days = histByVlan.get(row.vlan_id);
    if (!days) { days = new Map(); histByVlan.set(row.vlan_id, days); }
    if (days.size < 7 && !days.has(row.day_key)) days.set(row.day_key, Number(row.total_bytes || 0));
  }

  const cardsByVlan = new Map<number, CardUsage[]>();
  for (const card of cards) {
    const list = cardsByVlan.get(card.vlan_id) || [];
    list.push(card);
    cardsByVlan.set(card.vlan_id, list);
  }
  for (const list of cardsByVlan.values()) list.sort((a, b) => b.total_bytes - a.total_bytes);

  const globalUsers = new Map<string, CardUsage>();
  for (const card of cards) {
    const existing = globalUsers.get(card.username);
    if (!existing) globalUsers.set(card.username, { ...card });
    else {
      existing.total_bytes += card.total_bytes;
      existing.download_bytes += card.download_bytes;
      existing.upload_bytes += card.upload_bytes;
      existing.session_count += card.session_count;
      if (!existing.profile && card.profile) existing.profile = card.profile;
    }
  }
  const globalPackages = new Map<string, number>();
  for (const card of globalUsers.values()) {
    const profile = card.profile || "غير محددة";
    globalPackages.set(profile, (globalPackages.get(profile) || 0) + 1);
  }
  const packageSummary = [...globalPackages.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([profile, count]) => profile + " × " + count);

  const enriched = current.map((row) => {
    const values = [...(histByVlan.get(row.vlan_id)?.values() || [])];
    const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
    const trend = avg > 0 ? ((Number(row.total_bytes || 0) - avg) / avg) * 100 : null;
    return { row, avg, historyDays: values.length, trend };
  });
  const enabled = enriched.filter((x) => !x.row.disabled);
  const used = enabled.filter((x) => Number(x.row.total_bytes || 0) > 0).sort((a, b) => Number(b.row.total_bytes) - Number(a.row.total_bytes));
  const highest = used[0] || null;
  const lowest = used.length ? used[used.length - 1] : null;
  const zero = enabled.filter((x) => Number(x.row.total_bytes || 0) === 0);
  const drops = enabled
    .filter((x) => x.historyDays >= 3 && x.avg >= 0.5 * GIB && Number(x.row.total_bytes || 0) <= x.avg * 0.35)
    .sort((a, b) => (a.trend ?? 0) - (b.trend ?? 0));
  const spikes = enabled
    .filter((x) => x.historyDays >= 3 && x.avg >= 0.5 * GIB && Number(x.row.total_bytes || 0) >= x.avg * 2.5)
    .sort((a, b) => Number(b.row.total_bytes) - Number(a.row.total_bytes));

  const total = enabled.reduce((sum, x) => sum + Number(x.row.total_bytes || 0), 0);
  const allCards = [...cards].sort((a, b) => b.total_bytes - a.total_bytes);
  const states = await dbGet<UsageState>("tg_vlan_usage_state", {
    network_id: "eq." + network.id,
    day_key: "eq." + dayKey,
    select: "*",
    limit: "5000",
  });
  const firstSample = states
    .map((x) => new Date(x.first_sample_at).getTime())
    .filter(Number.isFinite)
    .sort((a, b) => a - b)[0];
  const dayStart = currentDayStart(timeZone).getTime();
  const partial = Number.isFinite(firstSample) && firstSample - dayStart > 15 * 60_000;

  const topLines = used.slice(0, 5).map((x, i) =>
    (i + 1) + ". <b>VLAN " + x.row.vlan_id + "</b> " + esc(x.row.vlan_name) + " — <b>" + formatGb(x.row.total_bytes) + " GB</b>"
  );
  const dropLines = drops.slice(0, 5).map((x) =>
    "• VLAN " + x.row.vlan_id + " — اليوم <b>" + formatGb(x.row.total_bytes) + " GB</b> مقابل متوسط " +
    formatGb(x.avg) + " GB (" + pct(x.trend ?? 0) + ")"
  );
  const spikeLines = spikes.slice(0, 3).map((x) =>
    "• VLAN " + x.row.vlan_id + " — <b>" + formatGb(x.row.total_bytes) + " GB</b> (" + pct(x.trend ?? 0) + " عن المتوسط)"
  );
  const cardLines = allCards.slice(0, 5).map((x, i) =>
    (i + 1) + ". <code>" + esc(x.username) + "</code> • " + esc(x.profile || "بدون باقة") +
    " • VLAN " + x.vlan_id + " • " + formatGb(x.total_bytes) + " GB"
  );

  let summary =
    "📈 <b>" + esc(network.identity || network.label) + " • تقرير VLAN اليومي</b>\n" +
    "━━━━━━━━━━━━━━━━━━\n" +
    "📅 " + esc(dayKey) + "\n" +
    "📦 إجمالي حركة VLANs: <b>" + formatGb(total) + " GB</b>\n" +
    "🧩 VLANs: <b>" + current.length + "</b> • مفعلة " + enabled.length + " • بدون حركة " + zero.length + "\n" +
    "🎫 كروت استخدمت اليوم: <b>" + globalUsers.size + "</b>\n" +
    "📦 الباقات: <b>" + esc(packageSummary.slice(0, 12).join(" • ") || "غير متاحة") + "</b>" +
    (packageSummary.length > 12 ? " • +" + (packageSummary.length - 12) + " باقة" : "") + "\n" +
    "🧾 جلسات User Manager المطابقة: <b>" + cards.reduce((s, x) => s + x.session_count, 0) + "</b>\n\n";

  if (highest) summary += "🔥 الأعلى: <b>VLAN " + highest.row.vlan_id + "</b> — " + formatGb(highest.row.total_bytes) + " GB\n";
  if (lowest) summary += "🌱 الأقل استخدامًا: <b>VLAN " + lowest.row.vlan_id + "</b> — " + formatGb(lowest.row.total_bytes) + " GB\n";
  if (zero.length) summary += "💤 بدون حركة اليوم: <b>" + zero.length + " VLAN</b>\n";

  summary += "\n🏆 <b>أعلى VLANs</b>\n" + (topLines.join("\n") || "لا توجد حركة مسجلة بعد.") + "\n";
  if (drops.length) summary += "\n⚠️ <b>هبوط غير معتاد مقارنة بالأيام السابقة</b>\n" + dropLines.join("\n") + "\n";
  if (spikes.length) summary += "\n📈 <b>ارتفاع غير معتاد</b>\n" + spikeLines.join("\n") + "\n";
  if (cardLines.length) summary += "\n🎫 <b>أعلى الكروت المحاسبية اليوم</b>\n" + cardLines.join("\n") + "\n";
  if (unmapped) summary += "\nℹ️ جلسات لم أستطع ربط IP الخاص بها بـVLAN: <b>" + unmapped + "</b>.\n";
  if (agentTruncated) summary += "\n⚠️ Agent وصل حد حجم جلسات التقرير؛ ملف الكروت قد يكون جزئيًا بينما عدادات VLAN نفسها كاملة.\n";
  if (partial) summary += "\n🟠 <b>ملاحظة أول يوم:</b> قياس عدادات VLAN بدأ الساعة " +
    esc(new Intl.DateTimeFormat("ar-YE", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(firstSample))) +
    "، لذلك حركة VLAN لهذا اليوم جزئية. من الغد يصبح التقرير يومًا كاملًا تقريبًا.\n";
  summary += "\n📎 أرفقت ملف TXT عربي مقروء + CSV كامل: كل VLAN + المقارنة + الكروت والجلسات.\n";
  summary += "ℹ️ حركة VLAN من عدادات Interface، واستهلاك الكروت من " + esc(sessionSource) + ".";

  const header = [
    "Date","VLAN ID","VLAN Name","Status","VLAN Total GB","VLAN Download/RX GB","VLAN Upload/TX GB",
    "7d Avg GB","Trend %","Cards Count","Sessions Count","Card","Card Download GB","Card Upload GB",
    "Card Total GB","Card Sessions","Card Profile","First Session","Last Session"
  ];
  const lines = [header.map(csvCell).join(",")];
  const sortedEnriched = [...enriched].sort((a, b) => a.row.vlan_id - b.row.vlan_id);
  const readable: string[] = [
    "تقرير VLAN اليومي — " + String(network.identity || network.label),
    "التاريخ: " + dayKey,
    "إجمالي حركة VLANs: " + formatGb(total) + " GB",
    "مصدر الكروت: " + sessionSource,
    "إجمالي الكروت المستخدمة اليوم: " + globalUsers.size,
    "توزيع الباقات: " + (packageSummary.join(" | ") || "غير متاح"),
    "",
  ];
  for (const x of sortedEnriched) {
    const vlanCards = cardsByVlan.get(x.row.vlan_id) || [];
    const rows = vlanCards.length ? vlanCards : [null];
    for (const card of rows) {
      lines.push([
        dayKey,x.row.vlan_id,x.row.vlan_name,
        x.row.disabled ? "disabled" : (x.row.running ? "running" : "not-running"),
        formatGb(x.row.total_bytes),formatGb(x.row.rx_bytes),formatGb(x.row.tx_bytes),
        x.historyDays ? formatGb(x.avg) : "",
        x.trend == null ? "" : x.trend.toFixed(0),
        x.row.cards_count,x.row.sessions_count,card?.username || "",
        card ? formatGb(card.download_bytes) : "",card ? formatGb(card.upload_bytes) : "",
        card ? formatGb(card.total_bytes) : "",card?.session_count || "",card?.profile || "",
        card?.first_session || "",card?.last_session || "",
      ].map(csvCell).join(","));
    }
    readable.push(
      "============================================================",
      "VLAN " + x.row.vlan_id + " — " + x.row.vlan_name,
      "الحالة: " + (x.row.disabled ? "معطلة" : (x.row.running ? "تعمل" : "غير Running")),
      "الإجمالي اليوم: " + formatGb(x.row.total_bytes) + " GB",
      "RX/Download: " + formatGb(x.row.rx_bytes) + " GB",
      "TX/Upload: " + formatGb(x.row.tx_bytes) + " GB",
      "متوسط آخر " + x.historyDays + " أيام: " + (x.historyDays ? formatGb(x.avg) + " GB" : "لا يوجد تاريخ كافٍ"),
      "التغير: " + (x.trend == null ? "—" : pct(x.trend)),
      "الكروت: " + x.row.cards_count + " | الجلسات: " + x.row.sessions_count,
      "الباقات: " + (() => {
        const counts = new Map<string, Set<string>>();
        for (const card of vlanCards) {
          const profile = card.profile || "غير محددة";
          const users = counts.get(profile) || new Set<string>();
          users.add(card.username);
          counts.set(profile, users);
        }
        return [...counts.entries()]
          .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
          .map(([profile, users]) => profile + " × " + users.size)
          .join(" | ") || "لا توجد";
      })()
    );
    if (!vlanCards.length) readable.push("الكروت المستخدمة: لا توجد جلسات User Manager مرتبطة بهذه VLAN اليوم.");
    else {
      readable.push("الكروت المستخدمة:");
      vlanCards.forEach((card,index)=>readable.push(
        "  " + (index + 1) + ") " + card.username +
        " | الباقة " + (card.profile || "غير محددة") +
        " | " + formatGb(card.total_bytes) + " GB" +
        " | جلسات " + card.session_count +
        (card.first_session ? " | أول " + card.first_session : "") +
        (card.last_session ? " | آخر " + card.last_session : "")
      ));
    }
    readable.push("");
  }

  await send(chatId, summary);
  await sendTextDocument(
    chatId,
    "vlan-daily-" + dayKey + "-" + String(network.identity || network.label).replace(/[^A-Za-z0-9_.-]+/g, "_") + ".txt",
    readable.join("\r\n"),
    "📄 التقرير العربي الكامل لكل VLAN والكروت • " + esc(network.identity || network.label) + " • " + esc(dayKey)
  );
  await sendCsv(
    chatId,
    "vlan-daily-" + dayKey + "-" + String(network.identity || network.label).replace(/[^A-Za-z0-9_.-]+/g, "_") + ".csv",
    lines.join("\r\n"),
    "📊 التفاصيل الكاملة لتقرير VLAN اليومي • " + esc(network.identity || network.label) + " • " + esc(dayKey),
  );
  return {
    vlans: current.length,
    total_bytes: total,
    cards: new Set(cards.map((x) => x.username)).size,
    drops: drops.length,
    spikes: spikes.length,
    partial,
  };
}


async function buildAndSendPreviewReport(
  chatId: number,
  network: Network,
  timeZone: string,
  dayKey: string,
  cards: CardUsage[],
  unmapped: number,
  considered: number,
  crossMidnight: number,
  sessionSource: string,
) {
  await persistCardUsage(network.id, dayKey, cards);
  const current = await dbGet<UsageDaily>("tg_vlan_usage_daily", {
    network_id: "eq." + network.id,
    day_key: "eq." + dayKey,
    select: "*",
    order: "vlan_id.asc",
    limit: "5000",
  });
  if (!current.length) throw new Error("لا توجد بيانات VLAN محفوظة لليوم " + dayKey);

  const state = await dbGet<UsageState>("tg_vlan_usage_state", {
    network_id: "eq." + network.id,
    select: "*",
    limit: "5000",
  });
  const cumulative = state.reduce((s,x)=>s+Number(x.last_rx_bytes||0)+Number(x.last_tx_bytes||0),0);
  const enabled = current.filter(x=>!x.disabled);
  const total = enabled.reduce((s,x)=>s+Number(x.total_bytes||0),0);
  const down = enabled.reduce((s,x)=>s+Number(x.rx_bytes||0),0);
  const up = enabled.reduce((s,x)=>s+Number(x.tx_bytes||0),0);
  const used = enabled.filter(x=>Number(x.total_bytes||0)>0).sort((a,b)=>Number(b.total_bytes||0)-Number(a.total_bytes||0));
  const uniqueCards = new Set(cards.map(x=>x.username)).size;
  const sessions = cards.reduce((s,x)=>s+x.session_count,0);

  const firstTimes=current.map(x=>x.first_sample_at?new Date(x.first_sample_at).getTime():NaN).filter(Number.isFinite);
  const lastTimes=current.map(x=>x.last_sample_at?new Date(x.last_sample_at).getTime():NaN).filter(Number.isFinite);
  const first=firstTimes.length?Math.min(...firstTimes):NaN;
  const last=lastTimes.length?Math.max(...lastTimes):NaN;
  const bounds=reportDayBounds(dayKey,timeZone);
  const partial=!Number.isFinite(first)||!Number.isFinite(last)||first>bounds.start.getTime()+15*60000||last<bounds.end.getTime()-15*60000;
  const fmtTime=(ms:number)=>Number.isFinite(ms)?new Intl.DateTimeFormat("ar-YE",{timeZone,hour:"2-digit",minute:"2-digit"}).format(new Date(ms)):"—";

  const top=used.slice(0,8).map((x,i)=>`${i+1}. <b>VLAN ${x.vlan_id}</b> • ${esc(x.vlan_name)} • <b>${formatGb(x.total_bytes)} GB</b>`).join("\n");
  let summary =
    "📊 <b>التقرير اليومي للشبكة</b>\n" +
    "━━━━━━━━━━━━━━━━━━\n" +
    "📡 <b>" + esc(network.identity || network.label) + "</b>\n" +
    "📅 " + esc(dayKey) + " • 00:00–24:00 بتوقيت اليمن\n" +
    (partial ? "🟠 <b>تغطية البيانات غير مكتملة:</b> " + esc(fmtTime(first)) + " → " + esc(fmtTime(last)) + "\n" : "🟢 <b>تغطية اليوم:</b> مكتملة تقريبًا\n") +
    "\n<b>الملخص</b>\n" +
    "📦 إجمالي VLANs اليوم: <b>" + formatGb(total) + " GB</b>\n" +
    "⬇️ Download/RX: <b>" + formatGb(down) + " GB</b>\n" +
    "⬆️ Upload/TX: <b>" + formatGb(up) + " GB</b>\n" +
    "🧩 VLANs: <b>" + current.length + "</b> • سجلت حركة " + used.length + "\n" +
    "🎫 الكروت الفريدة: <b>" + (considered ? String(uniqueCards) : "غير متاحة") + "</b>\n" +
    "🧾 الجلسات المطابقة: <b>" + (considered ? String(sessions) : "غير متاحة") + "</b>\n" +
    "🧮 العداد التراكمي الحالي للـVLANs: <b>" + formatGb(cumulative) + " GB</b>\n" +
    "\n🔥 <b>أعلى VLANs استهلاكًا</b>\n" + (top || "لا توجد حركة مسجلة") + "\n";

  if (!considered) summary += "\n⚠️ <b>الكروت:</b> لم يرجع User Manager جلسات قابلة للمطابقة لهذه الفترة؛ لا أعرض صفرًا على أنه استهلاك حقيقي.\n";
  if (unmapped) summary += "\nℹ️ جلسات User Manager غير مرتبطة بأي subnet/VLAN: <b>" + unmapped + "</b>\n";
  if (crossMidnight) summary += "\nℹ️ توجد <b>" + crossMidnight + "</b> جلسة عابرة لمنتصف الليل. الكرت يُحسب كمستخدم خلال اليوم، لكن بايتات تلك الجلسة هي عداد الجلسة الكامل وليست قصًا دقيقًا عند 00:00.\n";
  summary += "\n📄 أرفقت PDF منظم: ملخص + جميع VLANs + الكروت والجلسات المتاحة.\nℹ️ استهلاك VLAN اليومي منفصل عن العداد التراكمي.";

  await send(chatId, summary);

  const cardByVlan=new Map<number,CardUsage[]>();
  for(const card of cards){const list=cardByVlan.get(card.vlan_id)||[];list.push(card);cardByVlan.set(card.vlan_id,list);}
  for(const list of cardByVlan.values())list.sort((a,b)=>b.total_bytes-a.total_bytes);

  const vlanRows=current.map(x=>({
    vlan:String(x.vlan_id),name:String(x.vlan_name||""),total:formatGb(x.total_bytes)+" GB",
    down:formatGb(x.rx_bytes)+" GB",up:formatGb(x.tx_bytes)+" GB",
    cards:String(cardByVlan.get(x.vlan_id)?.length||0),
    sessions:String((cardByVlan.get(x.vlan_id)||[]).reduce((s,z)=>s+z.session_count,0)),
  }));
  const cardRows=[...cards].sort((a,b)=>a.vlan_id-b.vlan_id||b.total_bytes-a.total_bytes).map(x=>({
    vlan:String(x.vlan_id),card:x.username,profile:x.profile||"—",usage:formatGb(x.total_bytes)+" GB",
    sessions:String(x.session_count),first:x.first_session||"—",last:x.last_session||"—"
  }));

  const sections:any[]=[];
  for(let i=0;i<vlanRows.length;i+=50)sections.push({
    title:"تفاصيل VLANs " + (i+1) + "–" + Math.min(i+50,vlanRows.length),
    columns:[
      {key:"vlan",label:"VLAN",width:0.65},{key:"name",label:"الاسم",width:1.5},{key:"total",label:"اليوم",width:1},
      {key:"down",label:"RX",width:0.9},{key:"up",label:"TX",width:0.9},{key:"cards",label:"الكروت",width:0.7},{key:"sessions",label:"الجلسات",width:0.75}
    ],rows:vlanRows.slice(i,i+50)
  });
  if(cardRows.length){
    for(let i=0;i<cardRows.length;i+=45)sections.push({
      title:"الكروت والجلسات " + (i+1) + "–" + Math.min(i+45,cardRows.length),
      columns:[
        {key:"vlan",label:"VLAN",width:0.55},{key:"card",label:"الكرت",width:1.15},{key:"profile",label:"الباقة",width:1.1},
        {key:"usage",label:"الاستهلاك",width:0.9},{key:"sessions",label:"الجلسات",width:0.6},
        {key:"first",label:"أول جلسة",width:1.2},{key:"last",label:"آخر جلسة",width:1.2}
      ],rows:cardRows.slice(i,i+45)
    });
  }else{
    sections.push({title:"الكروت والجلسات",bullets:["لا توجد بيانات كروت موثوقة لهذه الفترة؛ لم يتم استبدال البيانات الناقصة بأصفار."]});
  }

  try{
    const {sendTelegramPdfReport}=await import("./telegram-pdf-report");
    await sendTelegramPdfReport(chatId,{
      title:"تقرير VLAN اليومي",
      subtitle:"ملخص تنفيذي ثم جميع VLANs والكروت والجلسات المتاحة",
      network:String(network.identity||network.label),
      reportType:"vlan-daily-preview",
      filenameHint:"vlan-daily-"+dayKey,
      summary:partial
        ?"بيانات اليوم غير مكتملة: التغطية من "+fmtTime(first)+" إلى "+fmtTime(last)+". الأرقام المعروضة لا تُقدَّم على أنها يوم كامل."
        :"تغطية اليوم مكتملة تقريبًا. استهلاك اليوم مفصول عن العدادات التراكمية.",
      metrics:[
        {label:"استهلاك VLANs اليوم",value:formatGb(total)+" GB",tone:partial?"warn":"good"},
        {label:"Download / RX",value:formatGb(down)+" GB"},
        {label:"Upload / TX",value:formatGb(up)+" GB"},
        {label:"الكروت الفريدة",value:considered?String(uniqueCards):"غير متاحة",tone:considered?"good":"warn"},
        {label:"الجلسات",value:considered?String(sessions):"غير متاحة",tone:considered?"neutral":"warn"},
        {label:"التراكمي الحالي",value:formatGb(cumulative)+" GB"},
      ],sections,
    });
  }catch(error){
    console.error("VLAN preview PDF failed",error);
    throw new Error("تم تجهيز بيانات التقرير لكن فشل إنشاء PDF: "+(error instanceof Error?error.message:String(error)));
  }

  return {day_key:dayKey,vlans:current.length,total_bytes:total,cards:uniqueCards,sessions,partial,cross_midnight:crossMidnight,session_source:sessionSource};
}

async function collectDirect(network: Network, timeZone: string) {
  const snapshot = await readDirectSnapshot(network);
  return applyVlanCounterSnapshot(network.id, snapshot, timeZone);
}

async function latestStateSample(networkId: string) {
  return (await dbGet<{ last_sample_at: string }>("tg_vlan_usage_state", {
    network_id: "eq." + networkId,
    select: "last_sample_at",
    order: "last_sample_at.desc",
    limit: "1",
  }))[0]?.last_sample_at || null;
}

async function recentAgentCommand(networkId: string, kind: string) {
  return (await dbGet<{ id: string; status: string; completed_at?: string | null; created_at: string }>("tg_agent_commands", {
    network_id: "eq." + networkId,
    kind: "eq." + kind,
    select: "id,status,completed_at,created_at",
    order: "created_at.desc",
    limit: "1",
  }))[0] ?? null;
}

async function queueAgent(
  network: Network,
  kind: "vlan_usage" | "vlan_daily_report_data",
  chatId: number,
  payload: Record<string, unknown>,
) {
  const active = await dbGet<{ id: string }>("tg_agent_commands", {
    network_id: "eq." + network.id,
    kind: "eq." + kind,
    status: "in.(pending,claimed)",
    select: "id",
    limit: "1",
  });
  if (active.length) return false;
  await dbInsert("tg_agent_commands", {
    network_id: network.id,
    telegram_user_id: network.telegram_user_id,
    chat_id: chatId,
    reply_message_id: null,
    kind,
    payload,
    status: "pending",
  });
  return true;
}

export async function runVlanUsageCollector() {
  const tasks = await dbGet<VlanReportTask>("tg_scheduled_tasks", {
    enabled: "eq.true",
    task_type: "eq.vlan_daily_report",
    select: "id,telegram_user_id,network_id,task_type,payload,timezone,next_run_at,enabled",
    limit: "500",
  });
  const unique = new Map<string, VlanReportTask>();
  for (const task of tasks) if (!unique.has(task.network_id)) unique.set(task.network_id, task);
  const results: Array<{ network_id: string; sampled: boolean; source: string; reason?: string }> = [];

  for (const task of unique.values()) {
    const network = await exactNetwork(task.telegram_user_id, task.network_id);
    if (!network) continue;
    const last = await latestStateSample(network.id);
    if (last && Date.now() - new Date(last).getTime() < SAMPLE_INTERVAL_MS) {
      results.push({ network_id: network.id, sampled: false, source: network.connection_mode, reason: "fresh" });
      continue;
    }
    const timeZone = validTimeZone(task.timezone || "") ? String(task.timezone) : DEFAULT_TIMEZONE;
    try {
      if (network.connection_mode === "direct") {
        const collected = await collectDirect(network, timeZone);
        results.push({
          network_id: network.id,
          sampled: collected.sampled > 0,
          source: "direct",
          ...(collected.sampled > 0 ? {} : { reason: "no-vlans" }),
        });
      } else {
        if (Number(network.agent_version || 0) < 7) {
          results.push({ network_id: network.id, sampled: false, source: "agent", reason: "agent-v7-required" });
          continue;
        }
        const lastCmd = await recentAgentCommand(network.id, "vlan_usage");
        const at = lastCmd?.completed_at || lastCmd?.created_at;
        if (at && lastCmd?.status === "success" && Date.now() - new Date(at).getTime() < SAMPLE_INTERVAL_MS) {
          results.push({ network_id: network.id, sampled: false, source: "agent", reason: "fresh-agent" });
          continue;
        }
        await queueAgent(network, "vlan_usage", 0, { telemetry: true, time_zone: timeZone });
        results.push({ network_id: network.id, sampled: true, source: "agent" });
      }
    } catch (error) {
      console.error("VLAN usage collector failed", network.id, error);
      results.push({ network_id: network.id, sampled: false, source: network.connection_mode, reason: String(error).slice(0, 180) });
    }
  }
  return results;
}

export async function runVlanDailyReportTask(task: VlanReportTask) {
  const network = await exactNetwork(task.telegram_user_id, task.network_id);
  if (!network) throw new Error("الشبكة المرتبطة بالتقرير لم تعد موجودة");
  const chatId = Number(task.payload?.chat_id || task.telegram_user_id);
  const timeZone = validTimeZone(String(task.timezone || "")) ? String(task.timezone) : DEFAULT_TIMEZONE;

  if (network.connection_mode === "agent") {
    if (Number(network.agent_version || 0) < 7) throw new Error("التقرير اليومي يحتاج Agent v7. افتح إعدادات تقرير VLAN للحصول على أمر التحديث.");
    await queueAgent(network, "vlan_usage", 0, { telemetry: true, time_zone: timeZone });
    const queued = await queueAgent(network, "vlan_daily_report_data", chatId, {
      time_zone: timeZone,
      network_label: network.identity || network.label,
    });
    if (!queued) throw new Error("يوجد تقرير VLAN قيد التنفيذ عبر Agent");
    return { queued: true };
  }

  const previewV2 = task.payload?.preview_v2 === true &&
    network.id === "bbc3c266-f516-4b83-a8ec-219729900869" &&
    task.telegram_user_id === 714096234 &&
    chatId === 714096234;

  if (previewV2) {
    const reportDay = typeof task.payload?.report_day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(String(task.payload.report_day))
      ? String(task.payload.report_day)
      : completedDayKey(timeZone);
    const progress = await send(chatId,
      "⏳ <b>جاري تجهيز التقرير اليومي للـ VLANs</b>\n📡 " + esc(network.identity || network.label) +
      "\n📅 " + esc(reportDay) + "\n\n1/4 • التحقق من بيانات اليوم…"
    );
    try {
      const states = await dbGet<UsageState>("tg_vlan_usage_state", {
        network_id: "eq." + network.id,
        select: "*",
        limit: "5000",
      });
      await edit(chatId, progress.message_id,
        "⏳ <b>جاري تجهيز التقرير اليومي للـ VLANs</b>\n📡 " + esc(network.identity || network.label) +
        "\n📅 " + esc(reportDay) + "\n\n2/4 • قراءة الكروت والجلسات من User Manager…"
      );
      const sessionData = await readDirectCards(network, states, reportDay);
      await edit(chatId, progress.message_id,
        "⏳ <b>جاري تجهيز التقرير اليومي للـ VLANs</b>\n📡 " + esc(network.identity || network.label) +
        "\n📅 " + esc(reportDay) + "\n\n3/4 • تنظيم VLANs والكروت وإنشاء PDF…"
      );
      const result = await buildAndSendPreviewReport(
        chatId, network, timeZone, reportDay,
        sessionData.cards, sessionData.unmapped, sessionData.considered,
        Number(sessionData.cross_midnight || 0), sessionData.source
      );
      await edit(chatId, progress.message_id,
        "✅ <b>اكتمل التقرير التجريبي</b>\n📡 " + esc(network.identity || network.label) +
        "\n📅 " + esc(reportDay) + "\n\nتم إرسال الملخص وملف PDF إلى هذا الحساب فقط."
      );
      return result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await edit(chatId, progress.message_id,
        "🔴 <b>تعذر إكمال التقرير التجريبي</b>\n📡 " + esc(network.identity || network.label) +
        "\n📅 " + esc(reportDay) + "\n\n" + esc(msg)
      );
      throw error;
    }
  }

  await collectDirect(network, timeZone);
  const states = await dbGet<UsageState>("tg_vlan_usage_state", {
    network_id: "eq." + network.id,
    day_key: "eq." + vlanReportDayKey(new Date(), timeZone),
    select: "*",
    limit: "5000",
  });
  const sessionData = await readDirectCards(network, states);
  return buildAndSendReport(
    chatId,
    network,
    timeZone,
    sessionData.cards,
    sessionData.unmapped,
    sessionData.source,
  );
}

function parseAgentSnapshot(data: Record<string, string>): CounterSnapshot[] {
  const rows: CounterSnapshot[] = [];
  for (const item of String(data.items || "").split(";").filter(Boolean)) {
    const [idRaw, name, rxRaw, txRaw, disabledRaw, runningRaw, cidrsRaw] = item.split("~");
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id < 1 || id > 4094) continue;
    rows.push({
      vlan_id: id,
      vlan_name: name || "VLAN " + id,
      rx_bytes: Math.max(0, Number(rxRaw || 0)),
      tx_bytes: Math.max(0, Number(txRaw || 0)),
      disabled: disabledRaw === "1",
      running: runningRaw !== "0",
      subnet_cidrs: String(cidrsRaw || "").split("&").filter(Boolean).join("|"),
    });
  }
  return rows;
}

export async function processAgentVlanUsageResult(
  networkId: string,
  data: Record<string, string>,
  timeZone = DEFAULT_TIMEZONE,
) {
  if (data.status !== "ok") throw new Error(data.error || "agent-vlan-usage-failed");
  const snapshot = parseAgentSnapshot(data);
  if (!snapshot.length) throw new Error("Agent لم يرجع أي VLAN");
  return applyVlanCounterSnapshot(networkId, snapshot, timeZone);
}

export async function processAgentVlanDailyReportResult(
  command: AgentCommand,
  data: Record<string, string>,
) {
  if (data.status !== "ok") {
    if (command.chat_id > 0) await send(command.chat_id, "🔴 تعذر تجهيز تقرير VLAN عبر Agent.\n<code>" + esc(data.error || "agent-report-failed") + "</code>");
    throw new Error(data.error || "agent-report-failed");
  }
  const network = await exactNetwork(command.telegram_user_id, command.network_id);
  if (!network) throw new Error("network-not-found");
  const timeZone = validTimeZone(String(command.payload?.time_zone || "")) ? String(command.payload?.time_zone) : DEFAULT_TIMEZONE;
  const states = await dbGet<UsageState>("tg_vlan_usage_state", {
    network_id: "eq." + network.id,
    day_key: "eq." + vlanReportDayKey(new Date(), timeZone),
    select: "*",
    limit: "5000",
  });
  const parsed = parseAgentSessions(data, states);
  return buildAndSendReport(
    command.chat_id,
    network,
    timeZone,
    parsed.cards,
    parsed.unmapped,
    data.session_source === "unavailable" ? "عدادات VLAN فقط (User Manager غير متاح)" : "User Manager عبر Agent",
    data.session_truncated === "1",
  );
}

async function reportTaskFor(userId: number, networkId: string) {
  return (await dbGet<VlanReportTask>("tg_scheduled_tasks", {
    telegram_user_id: "eq." + userId,
    network_id: "eq." + networkId,
    task_type: "eq.vlan_daily_report",
    select: "*",
    order: "created_at.desc",
    limit: "1",
  }))[0] ?? null;
}

async function enableReport(
  userId: number,
  chatId: number,
  network: Network,
  hour = DEFAULT_HOUR,
  minute = DEFAULT_MINUTE,
  timeZone = DEFAULT_TIMEZONE,
) {
  const tz = validTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;

  // Validate first so a user never sees "enabled" when the router is unreachable
  // or has no VLAN interfaces to report.
  if (network.connection_mode === "direct") {
    const baseline = await collectDirect(network, tz);
    if (baseline.sampled < 1) throw new Error("لم أجد أي VLAN على هذا الراوتر. لم يتم تفعيل التقرير.");
  } else {
    if (Number(network.agent_version || 0) < 7) throw new Error("التقرير الكامل يحتاج Agent v7.");
    await queueAgent(network, "vlan_usage", 0, { telemetry: true, time_zone: tz });
  }

  const spec: ScheduleSpec = { kind: "daily", hour, minute, text: "تقرير VLAN اليومي" };
  const next = nextVlanReportRun(spec, tz);
  const existing = await reportTaskFor(userId, network.id);
  const payload = { chat_id: chatId, spec, network_label: network.identity || network.label };
  if (existing) {
    await dbPatch("tg_scheduled_tasks", {
      enabled: true,
      payload,
      schedule_text: "يوميًا " + String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0"),
      timezone: tz,
      next_run_at: next.toISOString(),
      last_status: "scheduled",
      updated_at: new Date().toISOString(),
    }, { id: "eq." + existing.id, telegram_user_id: "eq." + userId });
  } else {
    await dbInsert("tg_scheduled_tasks", {
      telegram_user_id: userId,
      network_id: network.id,
      task_type: "vlan_daily_report",
      payload,
      schedule_text: "يوميًا " + String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0"),
      timezone: tz,
      next_run_at: next.toISOString(),
      last_status: "scheduled",
      enabled: true,
    });
  }
  return { next, timeZone: tz };
}

async function disableReport(userId: number, networkId: string) {
  const existing = await reportTaskFor(userId, networkId);
  if (!existing) return false;
  await dbPatch("tg_scheduled_tasks", {
    enabled: false,
    last_status: "disabled-by-user",
    updated_at: new Date().toISOString(),
  }, { id: "eq." + existing.id, telegram_user_id: "eq." + userId });
  return true;
}

function parseTime(text: string) {
  const match = /(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)(?:\s|$)/.exec(text);
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function isVlanReportPhrase(text: string) {
  return /(?:vlan|vlans|فيلان|فيلانات|فلان)/iu.test(text) &&
    /(?:تقرير|report|يومي|يوميا|استهلاك|استهلك|استهلاكها)/iu.test(text);
}

async function showMenu(chatId: number, userId: number, network: Network, settings = false) {
  const task = await reportTaskFor(userId, network.id);
  const enabled = Boolean(task?.enabled);
  const spec = task?.payload?.spec as ScheduleSpec | undefined;
  const time = spec?.kind === "daily"
    ? String(spec.hour).padStart(2, "0") + ":" + String(spec.minute).padStart(2, "0")
    : "23:55";
  const agentNote = network.connection_mode === "agent" && Number(network.agent_version || 0) < 7
    ? "\n\n⚠️ هذه الشبكة تحتاج <b>Agent v7</b> للتقرير الكامل."
    : "";
  const text =
    (settings ? "⚙️ <b>إعدادات الشبكة</b>\n━━━━━━━━━━━━━━━━━━\n" : "📈 <b>تقرير VLAN اليومي</b>\n━━━━━━━━━━━━━━━━━━\n") +
    "📡 " + esc(network.identity || network.label) + "\n" +
    "الحالة: " + (enabled ? "🟢 <b>مفعّل</b>" : "⚪ <b>متوقف</b>") + "\n" +
    (enabled ? "🕐 الإرسال: <b>" + esc(time) + "</b> • " + esc(task?.timezone || DEFAULT_TIMEZONE) + "\n" : "") +
    "\nيشمل: استهلاك كل VLAN، الكروت والجلسات، الأعلى والأقل، VLANs الراكدة، والمقارنة مع آخر 7 أيام." +
    "\n\nلتغيير الوقت: <code>/vlanreport 22:30</code>" + agentNote;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  rows.push([{ text: "📈 تقرير VLAN اليومي", callback_data: "vlan_report:menu" }]);
  if (enabled) {
    rows.push([{ text: "🧪 أرسل التقرير الآن", callback_data: "vlan_report:now" }]);
    rows.push([{ text: "❌ إيقاف التقرير", callback_data: "vlan_report:off" }]);
  } else {
    rows.push([{ text: "✅ تفعيل يوميًا 23:55", callback_data: "vlan_report:on" }]);
  }
  if (network.connection_mode === "agent" && Number(network.agent_version || 0) < 7) {
    rows.push([{ text: "⬆️ تحديث Agent للتقرير", callback_data: "vlan_report:agent_upgrade" }]);
  }
  return send(chatId, text, { inline_keyboard: rows });
}

export async function handleTelegramVlanDailyReport(update: TgUpdate): Promise<boolean> {
  const callback = update.callback_query;
  if (callback?.from) {
    const data = callback.data || "";
    if (data !== "settings" && !data.startsWith("vlan_report:")) return false;
    await answerCallback(callback.id);
    const ctx = await activeContext(callback.from.id);
    const chatId = callback.message?.chat.id ?? callback.from.id;
    if (!ctx) { await send(chatId, "📭 لا توجد شبكة نشطة. أضف شبكة أولاً."); return true; }
    const { network } = ctx;

    if (data === "settings" || data === "vlan_report:menu") {
      await showMenu(chatId, callback.from.id, network, data === "settings");
      return true;
    }
    if (data === "vlan_report:on") {
      if (network.connection_mode === "agent" && Number(network.agent_version || 0) < 7) {
        await showMenu(chatId, callback.from.id, network);
        return true;
      }
      try {
        const enabled = await enableReport(callback.from.id, chatId, network);
        await send(chatId, "✅ <b>تم تفعيل تقرير VLAN اليومي</b>\n📡 " + esc(network.identity || network.label) +
          "\n🕐 يوميًا 23:55\n⏭ القادم: " +
          esc(new Intl.DateTimeFormat("ar-YE", { timeZone: enabled.timeZone, dateStyle: "medium", timeStyle: "short" }).format(enabled.next)));
      } catch (error) {
        await send(chatId, "🔴 <b>لم يتم تفعيل التقرير</b>\n" + esc(error instanceof Error ? error.message : error) +
          "\n\nتحقق من اتصال الراوتر وبيانات API ثم جرّب مرة أخرى.");
      }
      return true;
    }
    if (data === "vlan_report:off") {
      await disableReport(callback.from.id, network.id);
      await send(chatId, "✅ تم إيقاف تقرير VLAN اليومي لهذه الشبكة. البيانات التاريخية السابقة محفوظة للمقارنة إذا فعلته لاحقًا.");
      return true;
    }
    if (data === "vlan_report:now") {
      const task = await reportTaskFor(callback.from.id, network.id);
      const synthetic: VlanReportTask = task || {
        id: "manual",
        telegram_user_id: callback.from.id,
        network_id: network.id,
        task_type: "vlan_daily_report",
        payload: { chat_id: chatId },
        timezone: DEFAULT_TIMEZONE,
        enabled: true,
      };
      await send(chatId, "⏳ جاري تجهيز تقرير VLAN الكامل...");
      try {
        await runVlanDailyReportTask({ ...synthetic, payload: { ...(synthetic.payload || {}), chat_id: chatId } });
      } catch (error) {
        await send(chatId, "🔴 <b>تعذر تجهيز التقرير الآن</b>\n" + esc(error instanceof Error ? error.message : error));
      }
      return true;
    }
    if (data === "vlan_report:agent_upgrade") {
      if (!network.agent_secret_ciphertext) {
        await send(chatId, "❌ تعذر تجهيز أمر التحديث. أعد ربط Agent من /networks إذا لزم.");
        return true;
      }
      const command = agentInstallCommand(network.id, decryptSecret(network.agent_secret_ciphertext));
      await send(chatId, "⬆️ <b>تحديث Agent v7</b>\nنفّذ هذا الأمر مرة واحدة في Terminal الراوتر:\n\n<code>" + esc(command) + "</code>\n\nبعدها انتظر اتصال Agent ثم فعّل التقرير.");
      return true;
    }
    return false;
  }

  const message = update.message;
  if (!message?.from || !message.text) return false;
  const raw = message.text.trim();
  const commandMatch = /^\/vlanreport(?:@\w+)?(?:\s+(.*))?$/i.exec(raw);
  const natural = !raw.startsWith("/") && isVlanReportPhrase(raw);
  if (!commandMatch && !natural) return false;

  const ctx = await activeContext(message.from.id);
  if (!ctx) { await send(message.chat.id, "📭 لا توجد شبكة نشطة. أضف شبكة أولاً."); return true; }
  const { network } = ctx;
  const arg = (commandMatch?.[1] || raw).trim().toLowerCase();

  if (/^(?:off|stop|disable)$/i.test(arg) || /(?:وقف|اطف|الغ|إلغاء|تعطيل).*(?:تقرير|فيلان|vlan)/iu.test(raw)) {
    await disableReport(message.from.id, network.id);
    await send(message.chat.id, "✅ تم إيقاف تقرير VLAN اليومي لهذه الشبكة.");
    return true;
  }
  if (/^(?:now|run)$/i.test(arg) || /(?:الان|الآن|الحين|الحال|now).*(?:تقرير|فيلان|vlan)|(?:ارسل|أرسل|جيب).*(?:تقرير).*(?:الان|الآن|الحين)/iu.test(raw)) {
    const task = await reportTaskFor(message.from.id, network.id);
    const synthetic: VlanReportTask = task || {
      id: "manual",
      telegram_user_id: message.from.id,
      network_id: network.id,
      task_type: "vlan_daily_report",
      payload: { chat_id: message.chat.id },
      timezone: DEFAULT_TIMEZONE,
      enabled: true,
    };
    await send(message.chat.id, "⏳ جاري تجهيز تقرير VLAN الكامل...");
    try {
      await runVlanDailyReportTask({ ...synthetic, payload: { ...(synthetic.payload || {}), chat_id: message.chat.id } });
    } catch (error) {
      await send(message.chat.id, "🔴 <b>تعذر تجهيز التقرير الآن</b>\n" + esc(error instanceof Error ? error.message : error));
    }
    return true;
  }

  const customTime = parseTime(raw);
  const wantsEnable = /^(?:on|enable|start)$/i.test(arg) ||
    /(?:شغل|فعل|فعّل|تفعيل|ابدا|ابدأ|enable|start).*(?:تقرير|فيلان|vlan)/iu.test(raw) ||
    Boolean(customTime);
  if (wantsEnable) {
    if (network.connection_mode === "agent" && Number(network.agent_version || 0) < 7) {
      await showMenu(message.chat.id, message.from.id, network);
      return true;
    }
    const hour = customTime?.hour ?? DEFAULT_HOUR;
    const minute = customTime?.minute ?? DEFAULT_MINUTE;
    try {
      const enabled = await enableReport(message.from.id, message.chat.id, network, hour, minute);
      await send(message.chat.id, "✅ <b>تم تفعيل تقرير VLAN اليومي</b>\n🕐 يوميًا " +
        String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0") +
        "\n⏭ القادم: " + esc(new Intl.DateTimeFormat("ar-YE", { timeZone: enabled.timeZone, dateStyle: "medium", timeStyle: "short" }).format(enabled.next)));
    } catch (error) {
      await send(message.chat.id, "🔴 <b>لم يتم تفعيل التقرير</b>\n" + esc(error instanceof Error ? error.message : error) +
        "\n\nتحقق من اتصال الراوتر وبيانات API ثم جرّب مرة أخرى.");
    }
    return true;
  }

  await showMenu(message.chat.id, message.from.id, network);
  return true;
}
