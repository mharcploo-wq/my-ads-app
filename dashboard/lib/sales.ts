import "server-only";
import path from "path";
import { openRoiStore, type RoiStore } from "./roiStore";

/** ยอดขายที่กรอกเอง + ตัวคูณ + ผล ROI — เก็บในเครื่องนี้ (data/ ไม่เข้า git) ไม่ส่งไป Meta */
const DATA = path.join(process.cwd(), "data");
const g = globalThis as unknown as { __adsRoiStore?: RoiStore };   // อยู่ข้ามการคอมไพล์ใหม่ของ next dev

/** ใช้ฐานข้อมูล ROI — ผิดพลาดแล้วแจ้งเป็นข้อความที่ผู้ใช้อ่านได้ (รายละเอียดอยู่ใน log) */
export function withStore<T>(fn: (s: RoiStore) => T): T {
  try {
    if (!g.__adsRoiStore) {
      const s = openRoiStore(path.join(DATA, "ads.db"));
      try { s.importLegacy(path.join(DATA, "sales.json")); } catch (e) { s.close(); throw e; }
      g.__adsRoiStore = s;
    }
    return fn(g.__adsRoiStore);
  } catch (e) {
    console.error("[roi]", e);
    throw new Error("เปิดฐานข้อมูลยอดขายไม่ได้ ลองใหม่อีกครั้ง");
  }
}
