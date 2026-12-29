import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openRoiStore } from "../lib/roiStore.ts";
import { withRoi } from "../lib/roi.ts";

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ads-roi-")), file = path.join(dir, "data", "ads.db");
  const s = openRoiStore(file);
  t.after(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, file, s };
}

test("เพิ่ม/ลบยอด — ลบข้ามแคมเปญไม่ได้", (t) => {
  const { s } = setup(t);
  const e = s.addSale({ campaign_id: "1", date: "2026-12-05", amount: 6500.5 });
  assert.deepEqual(s.sales(), [e]);
  assert.equal(s.removeSale("2", e.id), false);
  assert.equal(s.removeSale("1", e.id), true);
  assert.deepEqual(s.sales(), []);
});

test("ตัวคูณตั้งซ้ำ = ทับค่าเดิม", (t) => {
  const { s } = setup(t);
  s.setMultiplier("1", 1.5); s.setMultiplier("1", 2);
  assert.deepEqual(s.multipliers(), { 1: 2 });
});

test("campaign_roi เก็บครบ 3 สถานะ และคำนวณซ้ำไม่เพิ่มแถว", (t) => {
  const { file, s } = setup(t);
  s.addSale({ campaign_id: "1", date: "2026-12-05", amount: 3000 });
  const r = withRoi({ success: true, since: "2026-12-01", until: "2026-12-15", hidden: {}, table_total: 0, outside: { campaigns: 0, amount: 0 }, total: 0,
    amount_spent: { 1: 1000, 2: 0, 3: 200 }, purchase_value: {}, purchases: {}, meta_roas: {} }, ["1", "2", "3"].map((id) => ({ id, kids: [] })), s.sales(), {});
  s.saveRoi("act_1", r); s.saveRoi("act_1", r);
  const db = new DatabaseSync(file);
  const rows = db.prepare("SELECT campaign_id, status, roi, profit, manual_revenue FROM campaign_roi ORDER BY campaign_id").all().map((x) => Object.values(x));
  db.close();
  assert.deepEqual(rows, [["1", "OK", 200, 2000, 3000], ["2", "NO_SPEND", null, null, 0], ["3", "NO_REVENUE", null, null, 0]]);
});

test("ย้ายยอดจาก sales.json เดิมครั้งเดียว · ไฟล์เสีย = แจ้ง ไม่ทิ้งไฟล์", (t) => {
  const { dir, s } = setup(t), json = path.join(dir, "sales.json");
  const old = { id: "a", campaign_id: "1", date: "2026-12-05", amount: 100 };
  writeFileSync(json, JSON.stringify({ entries: [old] }));
  s.importLegacy(json); s.importLegacy(json);
  assert.deepEqual(s.sales(), [old]);
  assert.ok(!existsSync(json) && existsSync(`${json}.imported`));
  writeFileSync(json, "{");
  assert.throws(() => s.importLegacy(json));
  assert.ok(existsSync(json));
});
