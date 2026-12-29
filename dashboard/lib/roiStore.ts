import { existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import type { SaleEntry, SpendRange } from "./insightsTypes";

/** ตาราง SQLite ของ ROI — ใช้ผ่าน lib/sales.ts (แยกไว้ให้เทสต์เปิดไฟล์ชั่วคราวได้) */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS manual_revenue (
  id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL, date TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0), created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_manual_revenue_campaign ON manual_revenue (campaign_id, date);
CREATE TABLE IF NOT EXISTS campaign_setting (
  campaign_id TEXT PRIMARY KEY, value_multiplier REAL NOT NULL CHECK (value_multiplier > 0)
);
CREATE TABLE IF NOT EXISTS campaign_roi (
  campaign_id TEXT NOT NULL, since TEXT NOT NULL, until TEXT NOT NULL, account_id TEXT NOT NULL,
  spend REAL NOT NULL, meta_revenue REAL NOT NULL, meta_purchases INTEGER NOT NULL, meta_roas REAL,
  manual_revenue REAL NOT NULL, value_multiplier REAL NOT NULL,
  revenue REAL NOT NULL, revenue_source TEXT, roas REAL, roi REAL, profit REAL,
  status TEXT NOT NULL CHECK (status IN ('OK', 'NO_SPEND', 'NO_REVENUE')), updated_at TEXT NOT NULL,
  PRIMARY KEY (campaign_id, since, until)
);`;

export function openRoiStore(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  // ไม่ใช้ import ตรง ๆ: webpack ของ Next ไม่รู้จัก node:sqlite
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(file, { timeout: 3000 });
  db.exec(SCHEMA);

  const tx = (fn: () => void) => {
    db.exec("BEGIN IMMEDIATE");
    try { fn(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  const insert = db.prepare("INSERT OR IGNORE INTO manual_revenue (id, campaign_id, date, amount, created_at) VALUES (?, ?, ?, ?, ?)");
  const put = (s: SaleEntry) => insert.run(s.id, s.campaign_id, s.date, s.amount, new Date().toISOString());

  return {
    /** ย้ายยอดที่กรอกไว้ในไฟล์รุ่นก่อน (sales.json) เข้าตารางครั้งเดียว แล้วเก็บไฟล์เดิมเป็น .imported */
    importLegacy(json: string) {
      if (!existsSync(json)) return;
      const list = (JSON.parse(readFileSync(json, "utf8")) as { entries: SaleEntry[] }).entries;
      tx(() => list.forEach(put));
      renameSync(json, `${json}.imported`);
    },
    sales: () => db.prepare("SELECT id, campaign_id, date, amount FROM manual_revenue ORDER BY date, created_at").all().map((r) => ({ ...r })) as unknown as SaleEntry[],
    addSale(s: Omit<SaleEntry, "id">): SaleEntry {
      const entry = { id: randomUUID(), ...s };
      put(entry);
      return entry;
    },
    removeSale: (campaignId: string, id: string) => db.prepare("DELETE FROM manual_revenue WHERE id = ? AND campaign_id = ?").run(id, campaignId).changes > 0,
    multipliers: () => Object.fromEntries(db.prepare("SELECT campaign_id, value_multiplier FROM campaign_setting").all().map((r) => [r.campaign_id, r.value_multiplier])) as Record<string, number>,
    setMultiplier(campaignId: string, value: number) {
      db.prepare("INSERT INTO campaign_setting (campaign_id, value_multiplier) VALUES (?, ?) ON CONFLICT (campaign_id) DO UPDATE SET value_multiplier = excluded.value_multiplier").run(campaignId, value);
    },
    /** เก็บผลคำนวณล่าสุดของทุกแคมเปญในช่วงวันที่นี้ (คำนวณซ้ำ = ทับแถวเดิม) */
    saveRoi(accountId: string, r: SpendRange) {
      const q = db.prepare(`INSERT OR REPLACE INTO campaign_roi (campaign_id, since, until, account_id, spend, meta_revenue, meta_purchases, meta_roas,
        manual_revenue, value_multiplier, revenue, revenue_source, roas, roi, profit, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const now = new Date().toISOString();
      tx(() => {
        for (const id of Object.keys(r.multipliers)) {
          const x = r.roi[id];
          const manual = r.entries[id].reduce((a, e) => a + (e.in_range ? Math.round(e.amount * 100) : 0), 0) / 100;
          q.run(id, r.since, r.until, accountId, r.amount_spent[id] ?? 0, r.purchase_value[id] ?? 0, r.purchases[id] ?? 0, r.meta_roas[id] ?? null,
            manual, r.multipliers[id], x.revenue, x.source, x.roas, x.roi, x.profit, x.status, now);
        }
      });
    },
    close: () => db.close(),
  };
}
export type RoiStore = ReturnType<typeof openRoiStore>;
