import { NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/creator";
import { filterPeople } from "@/lib/igExport";
import { readIg } from "@/lib/igStore";

export const dynamic = "force-dynamic";

/** ตารางรายชื่อ — กรองตามคำค้น/ชื่อ/เฉพาะบัญชีสาธารณะ · ส่งไปแสดงทีละ limit แถว */
export async function GET(req: Request) {
  if (!isLocalRequest(req)) return NextResponse.json({ error: "ใช้ได้จากเครื่องนี้เท่านั้น" }, { status: 403 });
  const u = new URL(req.url);
  const db = await readIg();
  const all = Object.values(db.people);
  const rows = filterPeople(all, { q: u.searchParams.get("q"), keyword: u.searchParams.get("keyword"), publicOnly: u.searchParams.get("public") === "1" });
  const limit = Math.min(1000, Number(u.searchParams.get("limit")) || 200);
  const keywords = [...new Set(all.flatMap((p) => p.keywords))].sort();
  return NextResponse.json({ total: rows.length, all: all.length, keywords, rows: rows.slice(0, limit) });
}
