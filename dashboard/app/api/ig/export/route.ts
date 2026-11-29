import { isLocalRequest } from "@/lib/creator";
import { filterPeople, toCsv, toLinks, toXlsx } from "@/lib/igExport";
import { readIg, thaiDay } from "@/lib/igStore";

export const dynamic = "force-dynamic";

/** ⬇ Excel / ⬇ CSV / ⬇ .txt (ลิงก์ล้วน บรรทัดละลิงก์ ใช้กับ caption link) — ส่งออกตามตัวกรองที่เลือกอยู่บนหน้าจอ */
export async function GET(req: Request) {
  if (!isLocalRequest(req)) return new Response("ใช้ได้จากเครื่องนี้เท่านั้น", { status: 403 });
  const u = new URL(req.url);
  const db = await readIg();
  const keyword = u.searchParams.get("keyword");
  const rows = filterPeople(Object.values(db.people), { q: u.searchParams.get("q"), keyword, publicOnly: u.searchParams.get("public") === "1" });
  const base = `ig-followers-${(keyword || "all").replace(/[^\p{L}\p{N}_-]+/gu, "_")}-${thaiDay()}`;
  const fname = (ext: string) => `attachment; filename="ig-followers.${ext}"; filename*=UTF-8''${encodeURIComponent(`${base}.${ext}`)}`;
  const format = u.searchParams.get("format");
  if (format === "txt")
    return new Response(toLinks(rows), { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": fname("txt"), "cache-control": "no-store" } });
  if (format === "xlsx")
    return new Response(new Uint8Array(toXlsx(rows)), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": fname("xlsx") } });
  return new Response(toCsv(rows), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": fname("csv") } });
}
