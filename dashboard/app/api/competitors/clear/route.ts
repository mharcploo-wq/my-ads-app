import { NextResponse } from "next/server";
import { clearAll } from "@/lib/competitors";
import { isLocalRequest } from "@/lib/creator";

export const dynamic = "force-dynamic";

/** ปุ่ม 🗑 ล้างข้อมูล — ลบทุกอย่างยกเว้นธุรกิจของเรา (เก็บสำเนาใน data/ 3 ชุดล่าสุด) · มีงานค้าง = 409 */
export async function POST(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ ok: false, error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const r = await clearAll();
  return NextResponse.json(r, { status: r.ok ? 200 : 409 });
}
