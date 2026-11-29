import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/creator";
import { control, igStatus, openLoginWindow, resume, searchAccounts, startJob } from "@/lib/igCollector";
import type { IgAccount, IgSafetySettings } from "@/lib/igTypes";
import { updateIg } from "@/lib/igStore";
import { applySettings } from "@/lib/igSafety";

export const dynamic = "force-dynamic";

/** สถานะแท็บ "เก็บรายชื่อ IG" — login แล้วไหม · วันนี้เก็บไปกี่คน · งานล่าสุด */
export async function GET(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  return NextResponse.json(await igStatus());
}

type Body =
  | { action: "login" }
  | { action: "search"; q: string }
  | { action: "start"; keyword: string; accounts: IgAccount[] }
  | { action: "resume" | "pause" | "cancel" }
  | { action: "settings"; settings: Partial<IgSafetySettings> };

export async function POST(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ ok: false, error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const b = (await req.json().catch(() => ({}))) as Body;
  switch (b.action) {
    case "login":
      return NextResponse.json(await openLoginWindow());
    case "search": {
      const q = String(b.q ?? "").trim();
      if (!q) return NextResponse.json({ ok: false, error: "พิมพ์คำค้นก่อน" });
      return NextResponse.json(await searchAccounts(q.slice(0, 80)));
    }
    case "start": {
      const accounts = (Array.isArray(b.accounts) ? b.accounts : [])
        .filter((a) => /^\d+$/.test(String(a?.id)) && /^[\w.]{1,40}$/.test(String(a?.username)))
        .slice(0, 20);
      return NextResponse.json(await startJob(String(b.keyword ?? "").slice(0, 80), accounts));
    }
    case "resume":
      return NextResponse.json(await resume());
    case "pause":
    case "cancel":
      await control(b.action);
      return NextResponse.json({ ok: true });
    case "settings":
      await updateIg((db) => applySettings(db.safety, b.settings ?? {}));
      return NextResponse.json({ ok: true });
    default:
      return NextResponse.json({ ok: false, error: "ไม่รู้จักคำสั่ง" }, { status: 400 });
  }
}
