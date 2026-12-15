import { NextRequest, NextResponse } from "next/server";
import { GET as v6Installer } from "../install-v6/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Agent v7 keeps the proven v6 wire protocol/result endpoint, but advertises a
// newer capability level because daily VLAN reports now stream User Manager
// profile/package mappings in addition to VLAN counters and sessions.
export async function GET(req: NextRequest) {
  const response = await v6Installer(req);
  if (!response.ok) return response;
  let script = await response.text();
  const v6 = "&v=6";
  if (!script.includes(v6)) return new NextResponse("agent v7 poll template mismatch", { status: 500 });
  script = script.replace(v6, "&v=7");
  return new NextResponse(script, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
