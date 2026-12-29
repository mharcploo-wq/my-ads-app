import test from "node:test";
import assert from "node:assert/strict";
import { calcROI, parseMultiplier, parseSale, withRoi } from "../lib/roi.ts";

const NONE = { roas: null, roi: null, profit: null, tone: "none" };

test("calcROI · OK", () => {
  assert.deepEqual(calcROI({ spend: 1000, revenue: 3000 }), { status: "OK", revenue: 3000, source: "meta", roas: 3, roi: 200, profit: 2000, tone: "good" });
  assert.deepEqual(calcROI({ spend: 1000, manual_revenue: 500 }), { status: "OK", revenue: 500, source: "manual", roas: 0.5, roi: -50, profit: -500, tone: "bad" });
});

test("calcROI · NO_SPEND (spend = 0) ไม่หารด้วยศูนย์", () => {
  assert.deepEqual(calcROI({ spend: 0 }), { status: "NO_SPEND", revenue: 0, source: null, ...NONE });
  assert.deepEqual(calcROI({ spend: 0, manual_revenue: 900 }), { status: "NO_SPEND", revenue: 900, source: "manual", ...NONE });
});

test("calcROI · NO_REVENUE (revenue = 0) ไม่แสดงเป็นขาดทุน", () => {
  assert.deepEqual(calcROI({ spend: 1000, revenue: 0, manual_revenue: 0 }), { status: "NO_REVENUE", revenue: 0, source: null, ...NONE });
});

test("calcROI · ตัวคูณใช้กับยอด Meta เท่านั้น และไม่บวกยอดที่กรอก", () => {
  const meta = calcROI({ spend: 1000, revenue: 1000, manual_revenue: 7000, value_multiplier: 1.5 });
  assert.deepEqual([meta.revenue, meta.source, meta.roi], [1500, "meta", 50]);
  assert.equal(calcROI({ spend: 1000, manual_revenue: 7000, value_multiplier: 1.5 }).revenue, 7000);
});

test("calcROI · สีตามเกณฑ์ (0–20% = กำไรบาง)", () => {
  const tone = (manual_revenue) => calcROI({ spend: 1000, manual_revenue }).tone;
  assert.deepEqual([999.99, 1000, 1200, 1200.01].map(tone), ["bad", "thin", "thin", "good"]);
});

const spend = (x = {}) => ({
  success: true, since: "2026-12-01", until: "2026-12-15", hidden: {}, table_total: 0, outside: { campaigns: 0, amount: 0 }, total: 0,
  amount_spent: { 1: 1000, 2: 500, 3: 200, 11: 400 }, purchase_value: {}, purchases: {}, meta_roas: {}, ...x,
});
const sale = (campaign_id, date, amount) => ({ id: `${campaign_id}-${date}-${amount}`, campaign_id, date, amount });
const CAMPS = [{ id: "1", kids: ["11", "12"] }, { id: "2", kids: [] }, { id: "3", kids: [] }];
const run = (s, sales, mult = {}) => withRoi(s, CAMPS, sales, mult);

test("รวมเฉพาะยอดในช่วงวันที่ (นับวันเริ่มและวันจบ)", () => {
  const r = run(spend(), [sale("1", "2026-11-30", 9999), sale("1", "2026-12-15", 3000), sale("1", "2026-12-01", 2000), sale("1", "2026-12-16", 9999)]);
  assert.deepEqual([r.roi["1"].revenue, r.roi["1"].source, r.roi["1"].roas], [5000, "manual", 5]);
  assert.deepEqual(r.entries["1"].map((e) => [e.date, e.in_range]), [["2026-11-30", false], ["2026-12-01", true], ["2026-12-15", true], ["2026-12-16", false]]);
});

test("ชุดโฆษณาใช้ตัวคูณของแคมเปญแม่ และไม่นับซ้ำในยอดรวม", () => {
  const r = run(spend({ purchase_value: { 1: 1500, 11: 1200 } }), [sale("1", "2026-12-05", 7000)], { 1: 2 });
  assert.equal(r.roi["1"].revenue, 3000);
  assert.equal(r.roi["11"].roas, 6);
  assert.equal(r.roi["12"], undefined);
  assert.deepEqual([r.roi_total.campaigns, r.roi_total.revenue, r.roi_total.roi], [1, 3000, 200]);
  assert.deepEqual(r.multipliers, { 1: 2, 2: 1, 3: 1 });
});

test("แถวรวมคิดเฉพาะแคมเปญที่มียอดขาย", () => {
  const r = run(spend(), [sale("1", "2026-12-05", 3000), sale("2", "2026-12-05", 1500)]);
  assert.deepEqual([r.roi_total.campaigns, r.roi_total.revenue, r.roi_total.roas, r.roi_total.profit], [2, 4500, 3, 3000]);
  assert.equal(r.roi["3"].status, "NO_REVENUE");
});

test("ไม่มียอดขายเลย / แคมเปญนอกตาราง / ทศนิยมไม่เพี้ยน", () => {
  assert.equal(run(spend(), []).roi_total, null);
  assert.equal(run(spend(), [sale("99", "2026-12-05", 100)]).entries["99"], undefined);
  assert.equal(run(spend(), [sale("1", "2026-12-05", 0.1), sale("1", "2026-12-06", 0.2)]).roi["1"].revenue, 0.3);
});

test("ตรวจยอดที่กรอก", () => {
  const p = (x = {}, id = "1") => parseSale(id, { date: "2026-12-05", amount: "6,500.50", ...x }, "2026-12-28");
  assert.deepEqual(p(), { campaign_id: "1", date: "2026-12-05", amount: 6500.5 });
  assert.equal(p({ date: "2026-12-28", amount: 6500 }).amount, 6500);
  assert.equal(p({ date: undefined }).date, "2026-12-28");
  for (const id of ["x", "1\n", "", null]) assert.equal(typeof p({}, id), "string");
  for (const bad of [{ date: "2026-02-30" }, { date: "" }, { date: "2026-12-29" }, { amount: "" }, { amount: "0" }, { amount: "-5" },
    { amount: "abc" }, { amount: "1.234" }, { amount: "6,50" }, { amount: "1e5" }, { amount: "9999999999" }]) {
    assert.equal(typeof p(bad), "string", JSON.stringify(bad));
  }
  assert.equal(typeof parseSale("1", null, "2026-12-28"), "string");
});

test("ตรวจตัวคูณ", () => {
  assert.equal(parseMultiplier("1.25"), 1.25);
  assert.equal(parseMultiplier(2), 2);
  for (const bad of ["", null, 0, "-1", "abc", "101", "1e2", "1.23456"]) assert.equal(typeof parseMultiplier(bad), "string", String(bad));
});
