import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/creator";
import { parseSale } from "@/lib/roas";
import { addSale, removeSale } from "@/lib/sales";

export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

/** เพิ่มยอดขายที่กรอกเอง — POST {campaign_id, date, amount} */
export async function POST(req: Request) {
  if (!isLocalRequest(req)) return fail("ใช้ได้จากเครื่องนี้เท่านั้น", 403);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);   // เวลาไทย
  const sale = parseSale(await req.json().catch(() => null), today);
  if (typeof sale === "string") return fail(sale, 400);
  try {
    await addSale(sale);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}

/** ลบยอดขาย 1 รายการ — DELETE ?id= */
export async function DELETE(req: Request) {
  if (!isLocalRequest(req)) return fail("ใช้ได้จากเครื่องนี้เท่านั้น", 403);
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return fail("ไม่พบรายการที่จะลบ", 400);
  try {
    await removeSale(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
