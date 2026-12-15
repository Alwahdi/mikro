import { NextRequest, NextResponse } from "next/server";
import { GET as v5Installer } from "../install-v5/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const v6Blocks = `
    :if ($kind = "VLAN_USAGE") do={
        :do {
            :local part 0
            :local count 0
            :local items ""
            :local total 0
            :foreach v in=[/interface vlan find] do={
                :set total ($total + 1)
                :local vid [/interface vlan get $v vlan-id]
                :local vn [/interface vlan get $v name]
                :local ds 0
                :local rn 1
                :do { :if ([/interface vlan get $v disabled] = true) do={ :set ds 1 } } on-error={}
                :do { :if ([/interface vlan get $v running] = false) do={ :set rn 0 } } on-error={}
                :local rx 0
                :local tx 0
                :local ii [/interface find where name=$vn]
                :if ([:len $ii] > 0) do={
                    :do { :set rx [/interface get [:pick $ii 0] rx-byte] } on-error={}
                    :do { :set tx [/interface get [:pick $ii 0] tx-byte] } on-error={}
                }
                :local cidrs ""
                :do {
                    :foreach a in=[/ip address find where interface=$vn and disabled=no] do={
                        :local av [/ip address get $a address]
                        :if ([:len $cidrs] > 0) do={ :set cidrs ($cidrs . "&") }
                        :set cidrs ($cidrs . $av)
                    }
                } on-error={}
                :if ([:len $items] > 0) do={ :set items ($items . ";") }
                :set items ($items . $vid . "~" . $vn . "~" . $rx . "~" . $tx . "~" . $ds . "~" . $rn . "~" . $cidrs)
                :set count ($count + 1)
                :if ($count >= 24) do={
                    :local chunk ("id=" . $cmdId . "\\nstatus=chunk\\npart=" . $part . "\\nitems=" . $items)
                    :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$chunk keep-result=no } on-error={}
                    :set part ($part + 1)
                    :set count 0
                    :set items ""
                }
            }
            :if ([:len $items] > 0) do={
                :local chunk ("id=" . $cmdId . "\\nstatus=chunk\\npart=" . $part . "\\nitems=" . $items)
                :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$chunk keep-result=no } on-error={}
                :set part ($part + 1)
            }
            :set body ("id=" . $cmdId . "\\nstatus=ok\\ndone=1\\nparts=" . $part . "\\ntotal=" . $total)
        } on-error={
            :set body ("id=" . $cmdId . "\\nstatus=error\\nerror=vlan-usage-read-failed")
        }
    }

    :if ($kind = "VLAN_DAILY_REPORT_DATA") do={
        :do {
            :local ver [/system resource get version]
            :local major [:pick $ver 0 1]
            :local today [/system clock get date]
            :local part 0
            :local count 0
            :local total 0
            :local items ""
            :local truncated 0
            :local ppart 0
            :do {
                :local pcount 0
                :local pitems ""
                :if ($major = "7") do={
                    :foreach p in=[/user-manager user-profile find] do={
                        :local u [/user-manager user-profile get $p user]
                        :local pr [/user-manager user-profile get $p profile]
                        :local ps [/user-manager user-profile get $p state]
                        :if (([:len $u] > 0) && ([:len $pr] > 0)) do={
                            :if ([:len $pitems] > 0) do={ :set pitems ($pitems . ";") }
                            :set pitems ($pitems . $u . "~" . $pr . "~" . $ps)
                            :set pcount ($pcount + 1)
                            :if ($pcount >= 28) do={
                                :local pchunk ("id=" . $cmdId . "\\nstatus=profilechunk\\npart=" . $ppart . "\\nitems=" . $pitems)
                                :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$pchunk keep-result=no } on-error={}
                                :set ppart ($ppart + 1)
                                :set pcount 0
                                :set pitems ""
                            }
                        }
                    }
                } else={
                    :foreach urec in=[/tool user-manager user find] do={
                        :local u [/tool user-manager user get $urec username]
                        :local pr [/tool user-manager user get $urec actual-profile]
                        :if (([:len $u] > 0) && ([:len $pr] > 0)) do={
                            :if ([:len $pitems] > 0) do={ :set pitems ($pitems . ";") }
                            :set pitems ($pitems . $u . "~" . $pr . "~")
                            :set pcount ($pcount + 1)
                            :if ($pcount >= 28) do={
                                :local pchunk ("id=" . $cmdId . "\\nstatus=profilechunk\\npart=" . $ppart . "\\nitems=" . $pitems)
                                :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$pchunk keep-result=no } on-error={}
                                :set ppart ($ppart + 1)
                                :set pcount 0
                                :set pitems ""
                            }
                        }
                    }
                }
                :if ([:len $pitems] > 0) do={
                    :local pchunk ("id=" . $cmdId . "\\nstatus=profilechunk\\npart=" . $ppart . "\\nitems=" . $pitems)
                    :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$pchunk keep-result=no } on-error={}
                    :set ppart ($ppart + 1)
                }
            } on-error={}
            :if ($major = "7") do={
                :foreach s in=[/user-manager session find where started~$today] do={
                    :set total ($total + 1)
                    :if ($total <= 1200) do={
                        :local u [/user-manager session get $s user]
                        :local ip [/user-manager session get $s user-address]
                        :local dn [/user-manager session get $s download]
                        :local up [/user-manager session get $s upload]
                        :local st [/user-manager session get $s started]
                        :if ([:len $items] > 0) do={ :set items ($items . ";") }
                        :set items ($items . $u . "~" . $ip . "~" . $dn . "~" . $up . "~" . $st)
                        :set count ($count + 1)
                        :if ($count >= 22) do={
                            :local chunk ("id=" . $cmdId . "\\nstatus=chunk\\npart=" . $part . "\\nitems=" . $items)
                            :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$chunk keep-result=no } on-error={}
                            :set part ($part + 1)
                            :set count 0
                            :set items ""
                        }
                    } else={ :set truncated 1 }
                }
            } else={
                :foreach s in=[/tool user-manager session find where from-time~$today] do={
                    :set total ($total + 1)
                    :if ($total <= 1200) do={
                        :local u [/tool user-manager session get $s user]
                        :local ip [/tool user-manager session get $s user-ip]
                        :local dn [/tool user-manager session get $s download]
                        :local up [/tool user-manager session get $s upload]
                        :local st [/tool user-manager session get $s from-time]
                        :if ([:len $items] > 0) do={ :set items ($items . ";") }
                        :set items ($items . $u . "~" . $ip . "~" . $dn . "~" . $up . "~" . $st)
                        :set count ($count + 1)
                        :if ($count >= 22) do={
                            :local chunk ("id=" . $cmdId . "\\nstatus=chunk\\npart=" . $part . "\\nitems=" . $items)
                            :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$chunk keep-result=no } on-error={}
                            :set part ($part + 1)
                            :set count 0
                            :set items ""
                        }
                    } else={ :set truncated 1 }
                }
            }
            :if ([:len $items] > 0) do={
                :local chunk ("id=" . $cmdId . "\\nstatus=chunk\\npart=" . $part . "\\nitems=" . $items)
                :do { /tool fetch url=$resultUrl http-method=post http-header-field="Content-Type:text/plain" http-data=$chunk keep-result=no } on-error={}
                :set part ($part + 1)
            }
            :set body ("id=" . $cmdId . "\\nstatus=ok\\ndone=1\\nparts=" . $part . "\\nprofile_parts=" . $ppart . "\\ntotal_sessions=" . $total . "\\nsession_truncated=" . $truncated . "\\nsession_source=user-manager")
        } on-error={
            :set body ("id=" . $cmdId . "\\nstatus=ok\\ndone=1\\nparts=0\\nprofile_parts=" . $ppart . "\\ntotal_sessions=0\\nsession_truncated=0\\nsession_source=unavailable")
        }
    }

`;

export async function GET(req: NextRequest) {
  const response = await v5Installer(req);
  if (!response.ok) return response;
  let script = await response.text();

  script = script.replace('"/result-v5?network="', '"/result-v6?network="');
  const pollV5 = ':local pollUrl ($base . "/poll?network=" . $network . "&token=" . $token . "&v=5")';
  const pollV6 = ':local pollUrl ($base . "/poll?network=" . $network . "&token=" . $token . "&v=6")';
  if (!script.includes(pollV5)) return new NextResponse("agent v6 poll template mismatch", { status: 500 });
  script = script.replace(pollV5, pollV6);

  const marker = '    :do {\\n        /tool fetch url=$resultUrl http-method=post';
  if (!script.includes(marker)) return new NextResponse("agent v6 installer template mismatch", { status: 500 });
  script = script.replace(marker, v6Blocks + marker);

  return new NextResponse(script, {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
