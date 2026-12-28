import "server-only";
import { promises as fs } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import type { SaleEntry } from "./insightsTypes";

/** ยอดขายที่กรอกเองรายแคมเปญ — เก็บในเครื่องนี้ (data/ ไม่เข้า git) ไม่ส่งไป Meta */
const FILE = path.join(process.cwd(), "data", "sales.json");

let queue: Promise<unknown> = Promise.resolve();

export async function readSales(): Promise<SaleEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(FILE, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("อ่านไฟล์ยอดขายไม่ได้ ลองใหม่อีกครั้ง");
  }
  // ไฟล์เสีย = แจ้ง ไม่นับเป็นว่าง (ไม่งั้นการเพิ่มครั้งถัดไปจะเขียนทับยอดเดิมทั้งหมด)
  try {
    const list = (JSON.parse(raw) as { entries?: SaleEntry[] }).entries;
    if (Array.isArray(list)) return list;
  } catch { /* แจ้งด้านล่าง */ }
  throw new Error("ไฟล์ยอดขาย (dashboard/data/sales.json) เสีย เปิดอ่านไม่ได้ ยังไม่ได้เขียนทับ");
}

function update(fn: (list: SaleEntry[]) => SaleEntry[]): Promise<void> {
  const next = queue.then(async () => {
    const entries = fn(await readSales());
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE + ".tmp", JSON.stringify({ entries }, null, 1), "utf8");
    await fs.rename(FILE + ".tmp", FILE);
  });
  queue = next.catch(() => undefined);
  return next;
}

export const addSale = (s: Omit<SaleEntry, "id">) => update((list) => [...list, { id: randomUUID(), ...s }]);
export const removeSale = (id: string) => update((list) => list.filter((e) => e.id !== id));
