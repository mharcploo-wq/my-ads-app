import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { isLocalRequest, runCreator } from "@/lib/creator";
import { getInsights, isRange, isWho } from "@/lib/insights";
import type { SpendRange } from "@/lib/insightsTypes";

export const dynamic = "force-dynamic";

/** ยอดใช้จ่ายจริงตามวันที่เลือก — POST {range, who, account, since, until}
 *  รายการแคมเปญมาจากชุดเดียวกับที่หน้าจอแสดง (จาก cache) · server.py ตรวจวันที่ เลือก token ตามบัญชี และคิดยอดรวม */
export async function POST(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ ok: false, error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { range?: string; who?: string; account?: string; since?: string; until?: string } | null;
  const range = body?.range ?? "", who = body?.who ?? "", account = String(body?.account ?? "");
  if (!isRange(range) || !isWho(who)) return NextResponse.json({ ok: false, error: "ช่วงเวลาหรือตัวกรองไม่ถูกต้อง" }, { status: 400 });
  if (account && !/^act_\d+$/.test(account)) return NextResponse.json({ ok: false, error: "บัญชีโฆษณาไม่ถูกต้อง" }, { status: 400 });
  const data = await getInsights(range, who, false, account);
  if (!data.ok) return NextResponse.json({ ok: false, error: data.error }, { status: 502 });

  const adsets = data.campaigns.flatMap((c) => c.children);
  const tmp = path.join(os.tmpdir(), `ads-spend-${randomUUID()}`);
  await fs.mkdir(tmp, { recursive: true });
  try {
    const file = path.join(tmp, "spend.json");
    await fs.writeFile(file, JSON.stringify({
      account: data.account.id, since: body?.since, until: body?.until,
      campaign_ids: data.campaigns.map((c) => c.id), adset_ids: adsets.map((s) => s.id),
      ad_ids: adsets.flatMap((s) => s.children.map((a) => a.id)), other_ids: data.idle.map((c) => c.id),
    }), "utf8");
    const result = await runCreator<SpendRange>("claude", ["--campaign-spend-json", file], 120_000);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
