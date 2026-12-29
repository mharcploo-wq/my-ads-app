import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { isLocalRequest, runCreator } from "@/lib/creator";
import { getInsights, isRange, isWho } from "@/lib/insights";
import type { SpendResult } from "@/lib/insightsTypes";
import { withRoi } from "@/lib/roi";
import { withStore } from "@/lib/sales";

export const dynamic = "force-dynamic";

/** ผลล่าสุดจาก Meta — เพิ่ม/ลบยอดขายแล้วคิด ROI ใหม่ได้ทันที ไม่ต้องถาม Meta ซ้ำ */
const KEEP_MS = 10 * 60_000;
const gc = globalThis as unknown as { __adsSpendLast?: { spec: string; at: number; result: SpendResult } };   // อยู่ข้ามการคอมไพล์ใหม่ของ next dev

/** ยอดใช้จ่ายจริง + ยอดขาย + ROAS + ROI ตามวันที่เลือก — POST {range, who, account, since, until, reuse?}
 *  reuse = ใช้ผลจาก Meta ชุดเดิมถ้ายังตรงกันและไม่เกิน 10 นาที
 *  รายการแคมเปญมาจากชุดเดียวกับที่หน้าจอแสดง (จาก cache) · server.py ตรวจวันที่ เลือก token ตามบัญชี และคิดยอดรวม */
export async function POST(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ ok: false, error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { range?: string; who?: string; account?: string; since?: string; until?: string; reuse?: boolean } | null;
  const range = body?.range ?? "", who = body?.who ?? "", account = String(body?.account ?? "");
  if (!isRange(range) || !isWho(who)) return NextResponse.json({ ok: false, error: "ช่วงเวลาหรือตัวกรองไม่ถูกต้อง" }, { status: 400 });
  if (account && !/^act_\d+$/.test(account)) return NextResponse.json({ ok: false, error: "บัญชีโฆษณาไม่ถูกต้อง" }, { status: 400 });
  const data = await getInsights(range, who, false, account);
  if (!data.ok) return NextResponse.json({ ok: false, error: data.error }, { status: 502 });

  const adsets = data.campaigns.flatMap((c) => c.children);
  const spec = JSON.stringify({
    account: data.account.id, since: body?.since, until: body?.until,
    campaign_ids: data.campaigns.map((c) => c.id), adset_ids: adsets.map((s) => s.id),
    ad_ids: adsets.flatMap((s) => s.children.map((a) => a.id)), other_ids: data.idle.map((c) => c.id),
  });
  const rows = data.campaigns.map((c) => ({ id: c.id, kids: c.children.flatMap((s) => [s.id, ...s.children.map((a) => a.id)]) }));
  const reply = (r: SpendResult) => {
    if (!r.success) return NextResponse.json({ ok: true, result: r });
    return NextResponse.json({ ok: true, result: withStore((s) => {
      const full = withRoi(r, rows, s.sales(), s.multipliers());
      s.saveRoi(data.account.id, full);
      return full;
    }) });
  };
  const tmp = path.join(os.tmpdir(), `ads-spend-${randomUUID()}`);
  try {
    const last = gc.__adsSpendLast;
    if (body?.reuse && last?.spec === spec && Date.now() - last.at < KEEP_MS) return reply(last.result);
    await fs.mkdir(tmp, { recursive: true });
    const file = path.join(tmp, "spend.json");
    await fs.writeFile(file, spec, "utf8");
    const result = await runCreator<SpendResult>("claude", ["--campaign-spend-json", file], 120_000);
    if (result.success) gc.__adsSpendLast = { spec, at: Date.now(), result };
    return reply(result);
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
