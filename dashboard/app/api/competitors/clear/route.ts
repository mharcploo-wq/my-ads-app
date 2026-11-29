import { NextResponse } from "next/server";
import { clearAll } from "@/lib/competitors";
import { isLocalRequest } from "@/lib/creator";

export const dynamic = "force-dynamic";

/** ปุ่ม 🗑 ล้างข้อมูล — ลบทุกอย่างในหน้า รวมธุรกิจของเรา (เก็บสำเนาใน data/ 3 ชุดล่าสุด) · Claude จำรอบเดิมไว้ไม่ให้ซ้ำ
 *  body.forget = true → ลืมของเดิมทั้งหมดด้วย · มีงานค้าง = 409 */
export async function POST(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ ok: false, error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as { forget?: unknown };
  const r = await clearAll(body?.forget === true);
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
