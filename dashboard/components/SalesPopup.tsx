"use client";
import { useEffect, useState } from "react";
import { fmt } from "@/lib/calc";
import type { SpendRange } from "@/lib/insightsTypes";

const b2 = (v: number) => `฿${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** หน้าต่างเล็กลอยทับตาราง: เพิ่ม/ลบยอดขายที่กรอกเอง + ตั้งตัวคูณยอดจาก Meta ของ 1 แคมเปญ */
export default function SalesPopup({ id, name, top, spend, onSaved, onClose }: {
  id: string; name: string; top: number; spend: SpendRange; onSaved: () => Promise<void>; onClose: () => void;
}) {
  const [date, setDate] = useState(spend.until);
  const [amount, setAmount] = useState("");
  const [mult, setMult] = useState(String(spend.multipliers[id]));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);   // รายการที่กดลบครั้งแรกแล้ว รอยืนยัน
  const list = spend.entries[id] ?? [];

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const send = async (url: string, init: RequestInit) => {
    setBusy(true); setErr(null);
    try {
      const j = await (await fetch(url, init)).json();
      if (!j.ok) throw new Error(j.error);
      await onSaved();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false); setAsk(null);
    }
  };
  const add = async () => {
    if (await send(`/api/campaign/${id}/manual-revenue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, amount }) })) setAmount("");
  };
  const saveMult = () => send(`/api/campaign/${id}/value-multiplier`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value_multiplier: mult }) });

  return (
    <div className="in-pop num" role="dialog" aria-label={`ยอดขาย ${name}`} style={{ top }}>
      <div className="in-pop-h"><b title={name}>ยอดขาย · {name}</b><button type="button" className="in-x" aria-label="ปิด" onClick={onClose}>✕</button></div>
      {spend.roi[id]?.source === "meta" && <div className="hint">แคมเปญนี้ใช้ยอดจาก Meta ยอดที่กรอกไว้จึงไม่ถูกนับ</div>}
      <div className="in-pop-l">
        {list.map((e) => (
          <div className={`in-pop-r ${e.in_range ? "" : "off"}`} key={e.id}>
            <span>{fmt.dateLong(e.date)}</span>
            <b>{b2(e.amount)}</b>
            {!e.in_range && <small>นอกช่วงที่เลือก</small>}
            <button type="button" className="btn in-sm" disabled={busy}
              onClick={() => (ask === e.id ? send(`/api/campaign/${id}/manual-revenue?entry=${encodeURIComponent(e.id)}`, { method: "DELETE" }) : setAsk(e.id))}>{ask === e.id ? "ยืนยันลบ" : "ลบ"}</button>
          </div>
        ))}
        {!list.length && <div className="hint">ยังไม่มียอดขายของแคมเปญนี้</div>}
      </div>
      <form className="in-pop-f" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input type="date" aria-label="วันที่ขาย" required value={date} onChange={(e) => setDate(e.target.value)} />
        <input id="sale-amount" inputMode="decimal" aria-label="ยอดขาย (บาท)" placeholder="ยอดขาย (บาท)" autoFocus autoComplete="off" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button className="btn primary in-sm" disabled={busy}>{busy ? "กำลังบันทึก…" : "เพิ่มยอด"}</button>
      </form>
      <form className="in-pop-f" onSubmit={(e) => { e.preventDefault(); saveMult(); }}>
        <label className="in-mult" htmlFor="sale-mult">ตัวคูณยอดจาก Meta<small>ไม่คูณยอดที่กรอกเอง · 1 = ใช้ยอดเดิม</small></label>
        <input id="sale-mult" inputMode="decimal" autoComplete="off" required value={mult} onChange={(e) => setMult(e.target.value)} />
        <button className="btn in-sm" disabled={busy || mult.trim() === String(spend.multipliers[id])}>บันทึก</button>
      </form>
      {err && <div className="in-pop-e" role="alert">✕ {err}</div>}
    </div>
  );
}
