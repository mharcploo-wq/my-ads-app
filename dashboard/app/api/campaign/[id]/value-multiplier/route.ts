import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/creator";
import { isCampaignId, parseMultiplier } from "@/lib/roi";
import { withStore } from "@/lib/sales";

export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });

/** ตั้งตัวคูณยอดขายจาก Meta ของแคมเปญ — PUT {value_multiplier} · 1 = ใช้ยอดเดิม */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isLocalRequest(req)) return fail("ใช้ได้จากเครื่องนี้เท่านั้น", 403);
  const { id } = await params;
  if (!isCampaignId(id)) return fail("แคมเปญไม่ถูกต้อง", 400);
  const body = (await req.json().catch(() => null)) as { value_multiplier?: unknown } | null;
  const value = parseMultiplier(body?.value_multiplier);
  if (typeof value === "string") return fail(value, 400);
  try {
    withStore((s) => s.setMultiplier(id, value));
    return NextResponse.json({ ok: true, value_multiplier: value });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
