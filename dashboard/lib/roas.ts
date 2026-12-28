import type { RowSales, SaleEntry, SpendRange, SpendResult } from "./insightsTypes";

/** สูตรยอดขาย + ROAS ของหน้า "วิเคราะห์โฆษณา" (ใช้ที่ server เท่านั้น · เทสต์: tests/roas.test.mjs) */

const MAX_AMOUNT = 1_000_000_000;
const sum = (xs: number[]) => xs.reduce((a, x) => a + Math.round(x * 100), 0) / 100;   // บวกเป็นสตางค์ กันทศนิยมเพี้ยน
const ratio = (sales: number, spend: number) => (spend > 0 ? sales / spend : null);

const isDay = (d: unknown): d is string => {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** ตรวจยอดขายที่กรอก — คืนรายการที่พร้อมเก็บ หรือข้อความที่ผิด */
export function parseSale(x: { campaign_id?: unknown; date?: unknown; amount?: unknown } | null, today: string): Omit<SaleEntry, "id"> | string {
  if (typeof x?.campaign_id !== "string" || !/^\d+$/.test(x.campaign_id)) return "แคมเปญไม่ถูกต้อง";
  if (!isDay(x.date)) return "เลือกวันที่ขายให้ถูกต้อง";
  if (x.date > today) return "วันที่ขายต้องไม่เกินวันนี้";
  const text = String(x.amount ?? "").trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(text)) return "ใส่ยอดขายเป็นตัวเลข เช่น 6500 หรือ 6,500.50";
  const amount = Number(text.replace(/,/g, ""));
  if (amount <= 0) return "ยอดขายต้องมากกว่า 0";
  if (amount > MAX_AMOUNT) return "ยอดขายสูงเกินไป ตรวจตัวเลขอีกครั้ง";
  return { campaign_id: x.campaign_id, date: x.date, amount };
}

/** รวมยอดขายเข้ากับยอดใช้จ่ายของช่วงวันที่เดียวกัน */
export function withRoas(r: SpendResult, campaignIds: string[], all: SaleEntry[]): SpendRange {
  const entries: SpendRange["entries"] = {};
  for (const e of [...all].sort((a, b) => a.date.localeCompare(b.date))) {
    if (campaignIds.includes(e.campaign_id)) (entries[e.campaign_id] ??= []).push({ ...e, in_range: e.date >= r.since && e.date <= r.until });
  }
  const sales: Record<string, RowSales> = {};
  const put = (id: string, amount: number, source: RowSales["source"]) => { sales[id] = { amount, source, roas: ratio(amount, r.amount_spent[id] ?? 0) }; };
  for (const [id, list] of Object.entries(entries)) {
    const mine = list.filter((e) => e.in_range);
    if (mine.length) put(id, sum(mine.map((e) => e.amount)), "manual");
  }
  for (const [id, v] of Object.entries(r.purchase_value)) put(id, v, "meta");   // Meta มียอด → แทนยอดที่กรอก

  const sold = campaignIds.filter((id) => sales[id]);
  const amount = sum(sold.map((id) => sales[id].amount));
  return {
    ...r, sales, entries,
    sales_total: sold.length ? { campaigns: sold.length, amount, roas: ratio(amount, sum(sold.map((id) => r.amount_spent[id] ?? 0))) } : null,
  };
}
