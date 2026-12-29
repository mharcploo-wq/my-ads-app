import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/creator";
import { isCampaignId, parseSale } from "@/lib/roi";
import { withStore } from "@/lib/sales";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

/** กรอกยอดขายเอง เช่น ยอด Live — POST {amount, date?} · ไม่ส่ง date = วันนี้ (เวลาไทย) */
export async function POST(req: Request, { params }: Ctx) {
  if (!isLocalRequest(req)) return fail("ใช้ได้จากเครื่องนี้เท่านั้น", 403);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const sale = parseSale((await params).id, await req.json().catch(() => null), today);
  if (typeof sale === "string") return fail(sale, 400);
  try {
    return NextResponse.json({ ok: true, entry: withStore((s) => s.addSale(sale)) });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}

/** ลบยอดที่กรอก 1 รายการ — DELETE ?entry= */
export async function DELETE(req: Request, { params }: Ctx) {
  if (!isLocalRequest(req)) return fail("ใช้ได้จากเครื่องนี้เท่านั้น", 403);
  const { id } = await params, entry = new URL(req.url).searchParams.get("entry");
  if (!isCampaignId(id) || !entry) return fail("ไม่พบรายการที่จะลบ", 400);
  try {
    return withStore((s) => s.removeSale(id, entry)) ? NextResponse.json({ ok: true }) : fail("ไม่พบรายการที่จะลบ", 404);
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
