"use client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import SalesPopup from "./SalesPopup";
import type { Node, Rank, Sev, SpendRange } from "@/lib/insightsTypes";
import { AGENTS } from "@/lib/types";
import { fmt } from "@/lib/calc";
import { SEV } from "@/lib/insightsTypes";

const b2 = (v: number | null) => (v === null ? "—" : `฿${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const x2 = (v: number | null | undefined) => (v == null ? "—" : `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} เท่า`);
const int = (v: number) => Math.round(v).toLocaleString("en-US");

function Dots({ r }: { r: NonNullable<Node["ranking"]> }) {
  const one = (k: string, x: Rank) => <i key={k} className={x.level ?? "none"} />;
  return (
    <span className="in-rank" title={`คุณภาพ: ${r.quality.text}\nการมีส่วนร่วม: ${r.engagement.text}\nconversion: ${r.conversion.text}`}>
      {one("q", r.quality)}{one("e", r.engagement)}{one("c", r.conversion)}
    </span>
  );
}

/** ตาราง แคมเปญ → ชุดโฆษณา → โฆษณา (เจาะลงได้) — ตัวเลขทั้งหมดคิดที่ server */
export default function InsightsTable({ rows, open, onToggle, spend, onSales }: {
  rows: Node[]; open: Set<string>; onToggle: (id: string) => void; spend: SpendRange | null; onSales: () => Promise<void>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [edit, setEdit] = useState<{ id: string; name: string; top: number } | null>(null);
  const close = useCallback(() => setEdit(null), []);
  // ยอดขาย + ROAS อยู่ขวาสุด → ได้ยอดแล้วเลื่อนไปให้เห็นทันที และเกาะขอบขวาไว้เมื่อตารางกว้างขึ้น (กาง ▸ / ใส่ยอดขาย) จนกว่าผู้ใช้จะเลื่อนออกเอง
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(false);
  const loaded = !!spend;
  useLayoutEffect(() => {
    atEnd.current = loaded;
    if (!loaded) close();
  }, [loaded, close]);
  useLayoutEffect(() => {
    const t = scroller.current;
    if (t && atEnd.current) t.scrollLeft = t.scrollWidth;
  });
  const openEdit = (n: Node, btn: HTMLElement) =>
    setEdit({ id: n.id, name: n.name, top: btn.getBoundingClientRect().bottom - (box.current?.getBoundingClientRect().top ?? 0) + 6 });

  /** ช่องยอดขาย — กรอกเองได้เฉพาะแถวแคมเปญที่ Meta ไม่มียอด (หรือมียอดเก่าที่กรอกไว้ให้ตามไปลบได้) */
  const salesCell = (n: Node) => {
    if (!spend) return "—";
    const s = spend.sales[n.id], mine = n.level === "campaign" && (s?.source !== "meta" || !!spend.entries[n.id]);
    if (!s) return mine ? <button type="button" className="btn in-sm" onClick={(e) => openEdit(n, e.currentTarget)}>+ ใส่ยอดขาย</button> : "—";
    return (
      <span className="in-sale">
        <small className={`in-src ${s.source}`}>{s.source === "meta" ? "Meta" : "กรอกเอง"}</small>{b2(s.amount)}
        {mine && <button type="button" className="btn in-sm" aria-label={`แก้ยอดขาย ${n.name}`} onClick={(e) => openEdit(n, e.currentTarget)}>✎</button>}
      </span>
    );
  };

  const out: React.ReactNode[] = [];
  const walk = (n: Node, depth: number) => {
    const kids = n.children.length > 0;
    const on = open.has(n.id);
    const sev: Sev | null = n.flag;
    out.push(
      <tr key={n.id} className={`in-l${depth}`}>
        <td className="l">
          <span className="in-name">
            {kids ? (
              <button type="button" className="in-tw" aria-expanded={on} aria-label={on ? "ย่อ" : "เจาะลง"} onClick={() => onToggle(n.id)}>{on ? "▾" : "▸"}</button>
            ) : <span className="in-tw" />}
            <span className="in-nm" title={n.name}>{n.name}</span>
            {n.agent && <span className="tag"><span className="swatch" style={{ background: AGENTS[n.agent].color }} />{AGENTS[n.agent].label}</span>}
            {n.level === "campaign" && <span className={`in-st ${n.active ? "on" : ""}`}>{n.active ? "● เปิด" : "○ ปิด"}</span>}
            {sev && <span className={`in-sev ${sev}`} title={SEV[sev].label}>{SEV[sev].icon}</span>}
            <a className="in-am" href={n.link} target="_blank" rel="noreferrer" title="เปิดใน Ads Manager">↗</a>
          </span>
        </td>
        <td>{n.result ? <>{int(n.result.value)} <small className="in-u">{n.result.short}</small></> : "—"}</td>
        <td>{n.result?.cost != null ? b2(n.result.cost) : "—"}</td>
        <td>{b2(n.m.spend)}</td>
        <td>{int(n.m.impressions)}</td>
        <td>{int(n.m.reach)}</td>
        <td>{n.m.frequency.toFixed(2)}</td>
        <td>{n.m.link_ctr.toFixed(2)}%</td>
        <td>{b2(n.m.link_cpc)}</td>
        <td>{b2(n.m.cpm)}</td>
        <td>{n.ranking ? <Dots r={n.ranking} /> : ""}</td>
        <td className="in-sp">{b2(spend?.amount_spent[n.id] ?? null)}</td>
        <td className="in-sp">{salesCell(n)}</td>
        <td className="in-sp in-roas">{x2(spend?.sales[n.id]?.roas)}</td>
      </tr>,
    );
    if (!on) return;
    n.children.forEach((c) => walk(c, depth + 1));
    const rest = spend?.hidden[n.id];
    if (rest) out.push(
      <tr key={`${n.id}-rest`} className={`in-l${depth + 1} in-rest`}>
        <td className="l" colSpan={11}><span className="in-stick">อีก {rest.rows} {n.level === "campaign" ? "ชุดโฆษณา" : "โฆษณา"}ที่ใช้เงินในวันที่เลือก แต่ไม่ได้ใช้ในช่วงของตาราง</span></td>
        <td className="in-sp">{b2(rest.amount)}</td><td className="in-sp" /><td className="in-sp in-roas" />
      </tr>,
    );
  };
  rows.forEach((r) => walk(r, 1));

  const days = spend ? `${fmt.dateShort(spend.since)} – ${fmt.dateShort(spend.until)}` : "ตามวันที่เลือก";
  const sold = spend?.sales_total;
  return (
    <div className="in-tbox" ref={box}>
    <div className="table-scroll" ref={scroller} onScroll={(e) => { const t = e.currentTarget; atEnd.current = loaded && t.scrollLeft + t.clientWidth >= t.scrollWidth - 2; }}>
      <table className="in-table num">
        <thead>
          <tr>
            <th className="l">ชื่อ</th><th>ผลลัพธ์</th><th>ต้นทุน/ผลลัพธ์</th><th>ใช้ไป</th><th>การแสดงผล</th><th>การเข้าถึง</th>
            <th>ความถี่</th><th>CTR ลิงก์</th><th>CPC ลิงก์</th><th>CPM</th><th title="คุณภาพ · การมีส่วนร่วม · conversion">อันดับ Meta</th>
            <th className="in-sp" title="ยอดใช้จ่ายจริงจาก Meta ตามวันที่เลือกเหนือตาราง">ใช้จ่าย<br />{days}</th>
            <th className="in-sp" title="ใช้มูลค่าการซื้อจาก Meta เมื่อมี · ไม่มีใช้ยอดที่กรอกเอง">ยอดขาย<br />{days}</th>
            <th className="in-sp in-roas" title="ยอดขาย ÷ ค่าโฆษณา ในวันที่เลือก">ROAS</th>
          </tr>
        </thead>
        <tbody>{out}</tbody>
        {spend && <tfoot><tr><td className="l" colSpan={11}><span className="in-stick">รวม {rows.length} แคมเปญในตาราง{sold ? ` · ROAS คิดจาก ${sold.campaigns} แคมเปญที่มียอดขาย` : ""}</span></td><td className="in-sp">{b2(spend.table_total)}</td><td className="in-sp">{b2(sold?.amount ?? null)}</td><td className="in-sp in-roas">{x2(sold?.roas)}</td></tr></tfoot>}
      </table>
    </div>
    {edit && spend && <SalesPopup key={edit.id} {...edit} spend={spend} onSaved={onSales} onClose={close} />}
    </div>
  );
}

/** เก็บสถานะเปิด/ปิดแถว */
export function useOpenRows() {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return { open, toggle, reset: () => setOpen(new Set()) };
}
