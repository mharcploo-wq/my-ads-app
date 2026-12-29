import type { RoiRow, SaleEntry, SpendRange, SpendResult } from "./insightsTypes";

/** สูตรยอดขาย + ROAS + ROI ของหน้า "วิเคราะห์โฆษณา" (ใช้ที่ server เท่านั้น · เทสต์: tests/roi.test.mjs) */

const MAX_AMOUNT = 1_000_000_000;
const MAX_MULTIPLIER = 100;
/** ROI ไม่เกินค่านี้ (%) = กำไรบาง → สีเหลือง */
const THIN_ROI = 20;
const baht = (x: number) => Math.round(x * 100) / 100;
const sum = (xs: number[]) => xs.reduce((a, x) => a + Math.round(x * 100), 0) / 100;   // บวกเป็นสตางค์ กันทศนิยมเพี้ยน

export interface RoiInput {
  spend: number;
  revenue?: number;            // ยอดขายที่ Meta นับได้
  manual_revenue?: number;     // ยอดที่กรอกเอง เช่น ยอด Live
  value_multiplier?: number;   // ตัวคูณยอดจาก Meta (ไม่คูณยอดที่กรอกเอง)
}

/** คิด ROI 1 แถว · Meta มียอด = ใช้ Meta × ตัวคูณ ไม่มี = ใช้ยอดที่กรอกเอง (ไม่บวกกัน กันนับซ้ำ)
 *  NO_SPEND / NO_REVENUE → roas, roi, profit เป็น null (ไม่แสดงเป็นขาดทุน) */
export function calcROI({ spend, revenue = 0, manual_revenue = 0, value_multiplier = 1 }: RoiInput): RoiRow {
  const source = revenue > 0 ? "meta" : manual_revenue > 0 ? "manual" : null;
  const amount = source === "meta" ? baht(revenue * value_multiplier) : source === "manual" ? manual_revenue : 0;
  const none = { revenue: amount, source, roas: null, roi: null, profit: null, tone: "none" } as const;
  if (!(spend > 0)) return { status: "NO_SPEND", ...none };
  if (!(amount > 0)) return { status: "NO_REVENUE", ...none };
  const profit = baht(amount - spend);
  const roi = (profit / spend) * 100;
  return { status: "OK", revenue: amount, source, roas: amount / spend, roi, profit, tone: profit < 0 ? "bad" : roi <= THIN_ROI ? "thin" : "good" };
}

const isDay = (d: unknown): d is string => {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};
export const isCampaignId = (id: unknown): id is string => typeof id === "string" && /^\d{1,30}$/.test(id);

/** ตรวจยอดขายที่กรอก — คืนรายการที่พร้อมเก็บ หรือข้อความที่ผิด · ไม่ส่งวันที่ = วันนี้ */
export function parseSale(campaignId: unknown, x: { date?: unknown; amount?: unknown } | null, today: string): Omit<SaleEntry, "id"> | string {
  if (!isCampaignId(campaignId)) return "แคมเปญไม่ถูกต้อง";
  const date = x?.date ?? today;
  if (!isDay(date)) return "เลือกวันที่ขายให้ถูกต้อง";
  if (date > today) return "วันที่ขายต้องไม่เกินวันนี้";
  const text = String(x?.amount ?? "").trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(text)) return "ใส่ยอดขายเป็นตัวเลข เช่น 6500 หรือ 6,500.50";
  const amount = Number(text.replace(/,/g, ""));
  if (amount <= 0) return "ยอดขายต้องมากกว่า 0";
  if (amount > MAX_AMOUNT) return "ยอดขายสูงเกินไป ตรวจตัวเลขอีกครั้ง";
  return { campaign_id: campaignId, date, amount };
}

/** ตรวจตัวคูณยอดขาย — คืนตัวเลข หรือข้อความที่ผิด */
export function parseMultiplier(v: unknown): number | string {
  const text = String(v ?? "").trim();
  const n = /^\d+(\.\d{1,4})?$/.test(text) ? Number(text) : NaN;
  return n > 0 && n <= MAX_MULTIPLIER ? n : `ใส่ตัวคูณเป็นตัวเลขมากกว่า 0 ไม่เกิน ${MAX_MULTIPLIER} เช่น 1.2`;
}

/** รวมยอดขายเข้ากับยอดใช้จ่ายของช่วงวันที่เดียวกัน แล้วคิด ROI ทุกแคมเปญ
 *  campaigns[].kids = id ชุดโฆษณา/โฆษณาข้างใน (ใช้ตัวคูณของแคมเปญแม่ · แสดงเฉพาะแถวที่ Meta มียอด) */
export function withRoi(r: SpendResult, campaigns: { id: string; kids: string[] }[], all: SaleEntry[], multipliers: Record<string, number>): SpendRange {
  const entries: SpendRange["entries"] = Object.fromEntries(campaigns.map((c) => [c.id, []]));
  for (const e of [...all].sort((a, b) => a.date.localeCompare(b.date))) {
    entries[e.campaign_id]?.push({ ...e, in_range: e.date >= r.since && e.date <= r.until });
  }
  const roi: Record<string, RoiRow> = {};
  const mult: Record<string, number> = {};
  for (const c of campaigns) {
    const value_multiplier = mult[c.id] = multipliers[c.id] ?? 1;
    const row = (id: string, manual_revenue = 0) => calcROI({ spend: r.amount_spent[id] ?? 0, revenue: r.purchase_value[id], manual_revenue, value_multiplier });
    roi[c.id] = row(c.id, sum(entries[c.id].filter((e) => e.in_range).map((e) => e.amount)));
    for (const k of c.kids) if (r.purchase_value[k] > 0) roi[k] = row(k);
  }
  const sold = campaigns.filter((c) => roi[c.id].revenue > 0);
  const total = calcROI({ spend: sum(sold.map((c) => r.amount_spent[c.id] ?? 0)), manual_revenue: sum(sold.map((c) => roi[c.id].revenue)) });
  return { ...r, roi, entries, multipliers: mult, roi_total: sold.length ? { ...total, source: null, campaigns: sold.length } : null };
}
