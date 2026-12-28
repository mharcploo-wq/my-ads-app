import test from "node:test";
import assert from "node:assert/strict";
import { parseSale, withRoas } from "../lib/roas.ts";

const spend = (x = {}) => ({
  success: true, since: "2026-12-01", until: "2026-12-15", hidden: {}, table_total: 0, outside: { campaigns: 0, amount: 0 }, total: 0,
  amount_spent: { 1: 1000, 2: 500, 3: 200, 11: 400 }, purchase_value: {}, ...x,
});
const sale = (campaign_id, date, amount) => ({ id: `${campaign_id}-${date}-${amount}`, campaign_id, date, amount });
const IDS = ["1", "2", "3"];

test("รวมเฉพาะยอดในช่วงวันที่ (นับวันเริ่มและวันจบ)", () => {
  const r = withRoas(spend(), IDS, [sale("1", "2026-11-30", 9999), sale("1", "2026-12-15", 3000), sale("1", "2026-12-01", 2000), sale("1", "2026-12-16", 9999)]);
  assert.deepEqual(r.sales["1"], { amount: 5000, source: "manual", roas: 5 });
  assert.deepEqual(r.entries["1"].map((e) => [e.date, e.in_range]), [["2026-11-30", false], ["2026-12-01", true], ["2026-12-15", true], ["2026-12-16", false]]);
});

test("Meta มียอด → ใช้ของ Meta ไม่บวกยอดที่กรอก", () => {
  const r = withRoas(spend({ purchase_value: { 1: 1500, 11: 1200 } }), IDS, [sale("1", "2026-12-05", 7000)]);
  assert.deepEqual(r.sales["1"], { amount: 1500, source: "meta", roas: 1.5 });
  assert.equal(r.sales["11"].roas, 3);
  assert.deepEqual(r.sales_total, { campaigns: 1, amount: 1500, roas: 1.5 });   // ชุดโฆษณาไม่นับซ้ำในยอดรวม
});

test("แถวรวมคิดเฉพาะแคมเปญที่มียอดขาย", () => {
  const r = withRoas(spend(), IDS, [sale("1", "2026-12-05", 3000), sale("2", "2026-12-05", 1500)]);
  assert.deepEqual(r.sales_total, { campaigns: 2, amount: 4500, roas: 3 });
  assert.equal(r.sales["3"], undefined);
});

test("ไม่มียอดขายเลย / ไม่ได้ใช้เงิน / แคมเปญนอกตาราง", () => {
  assert.equal(withRoas(spend(), IDS, []).sales_total, null);
  assert.equal(withRoas(spend({ amount_spent: { 1: 0 } }), IDS, [sale("1", "2026-12-05", 100)]).sales["1"].roas, null);
  assert.deepEqual(withRoas(spend(), IDS, [sale("99", "2026-12-05", 100)]).entries, {});
});

test("ทศนิยมไม่เพี้ยน", () => {
  assert.equal(withRoas(spend(), IDS, [sale("1", "2026-12-05", 0.1), sale("1", "2026-12-06", 0.2)]).sales["1"].amount, 0.3);
});

test("ตรวจยอดที่กรอก", () => {
  const p = (x) => parseSale({ campaign_id: "1", date: "2026-12-05", amount: "6,500.50", ...x }, "2026-12-28");
  assert.deepEqual(p({}), { campaign_id: "1", date: "2026-12-05", amount: 6500.5 });
  assert.equal(p({ date: "2026-12-28", amount: 6500 }).amount, 6500);
  for (const bad of [{ campaign_id: "x" }, { campaign_id: "1\n" }, { date: "2026-02-30" }, { date: "" }, { date: "2026-12-29" },
    { amount: "" }, { amount: "0" }, { amount: "-5" }, { amount: "abc" }, { amount: "1.234" }, { amount: "6,50" }, { amount: "1e5" }, { amount: "9999999999" }]) {
    assert.equal(typeof p(bad), "string", JSON.stringify(bad));
  }
  assert.equal(typeof parseSale(null, "2026-12-28"), "string");
});
