"use client";
import { useCallback, useEffect, useState } from "react";
import { IG_CAP_MAX, IG_CAP_MIN, IG_CAP_STEP, profileUrl, type IgAccount, type IgPerson, type IgSafetySettings, type IgStatus, type JobStatus } from "@/lib/igTypes";

type People = { total: number; all: number; keywords: string[]; rows: IgPerson[] };

const STATUS_LABEL: Record<JobStatus, string> = {
  running: "กำลังเก็บ…", paused: "หยุดชั่วคราว", cap: "ครบเพดานวันนี้", blocked: "IG เตือน — หยุดแล้ว", cooldown: "พักหลัง IG เตือน", done: "เก็บเสร็จแล้ว", cancelled: "ยกเลิกแล้ว",
};
const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("th-TH"));
const thTime = (iso: string) => new Date(iso).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** เหลืออีกกี่นาที:วินาที / กี่ชั่วโมง */
function left(iso: string) {
  const ms = Math.max(0, Date.parse(iso) - Date.now());
  if (ms >= 3600_000) return `${Math.floor(ms / 3600_000)} ชม. ${Math.floor((ms % 3600_000) / 60_000)} นาที`;
  return `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")} นาที`;
}

async function post<T = { ok: boolean; error?: string }>(body: object): Promise<T> {
  const r = await fetch("/api/ig", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

export default function IgPanel() {
  const [st, setSt] = useState<IgStatus | null>(null);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<{ q: string; accounts: IgAccount[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // ตาราง
  const [people, setPeople] = useState<People | null>(null);
  const [filterQ, setFilterQ] = useState("");
  const [kw, setKw] = useState("");
  const [publicOnly, setPublicOnly] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [links, setLinks] = useState("");
  const [showSafe, setShowSafe] = useState(false);
  const [, tick] = useState(0); // นับถอยหลังป้ายพักทุกวินาที // ลิงก์ตามตัวกรอง บรรทัดละลิงก์ — โชว์ในกล่อง caption link

  const loadStatus = useCallback(async () => {
    try { setSt(await (await fetch("/api/ig", { cache: "no-store" })).json()); } catch { /* ลองใหม่รอบหน้า */ }
  }, []);
  const params = useCallback(() => {
    const p = new URLSearchParams();
    if (filterQ.trim()) p.set("q", filterQ.trim());
    if (kw) p.set("keyword", kw);
    if (publicOnly) p.set("public", "1");
    return p;
  }, [filterQ, kw, publicOnly]);
  const loadPeople = useCallback(async () => {
    try {
      const [p, l] = await Promise.all([
        fetch(`/api/ig/people?${params()}`, { cache: "no-store" }).then((r) => r.json()),
        fetch(`/api/ig/export?format=txt&${params()}`, { cache: "no-store" }).then((r) => r.text()),
      ]);
      setPeople(p); setLinks(l);
    } catch { /* ลองใหม่รอบหน้า */ }
  }, [params]);

  const running = st?.job?.status === "running";
  useEffect(() => { loadStatus(); }, [loadStatus]);
  useEffect(() => { loadPeople(); }, [loadPeople]);
  // ระหว่างเก็บ รีเฟรชทุก 3 วิ · ปกติทุก 15 วิ (เผื่อ login เสร็จในหน้าต่าง IG)
  useEffect(() => {
    const t = setInterval(() => { loadStatus(); if (running) loadPeople(); }, running ? 3000 : 15000);
    return () => clearInterval(t);
  }, [running, loadStatus, loadPeople]);

  const resting = !!st?.safety.rest || st?.job?.status === "cooldown";
  useEffect(() => {
    if (!resting) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [resting]);

  /** บันทึกการตั้งค่าความปลอดภัย (ทุกครั้งที่เปลี่ยน) */
  async function saveSafe(patch: Partial<IgSafetySettings>) {
    setSt((s) => (s ? { ...s, safety: { ...s.safety, settings: { ...s.safety.settings, ...patch } } } : s));
    await post({ action: "settings", settings: patch });
    await loadStatus();
  }

  /** คัดลอกลิงก์ทุกคนตามตัวกรองตอนนี้ (บรรทัดละลิงก์) ไปวางในโปรแกรม caption link */
  async function copyLinks() {
    try {
      const text = await (await fetch(`/api/ig/export?format=txt&${params()}`, { cache: "no-store" })).text();
      await navigator.clipboard.writeText(text);
      const count = text.split("\n").filter((l) => l.trim()).length;
      setCopied(`คัดลอกแล้ว ${n(count)} ลิงก์ — ไปวางในโปรแกรม caption link ได้เลย`);
    } catch {
      setCopied("คัดลอกไม่สำเร็จ — ลองกดปุ่ม ⬇ .txt แทน");
    }
    setTimeout(() => setCopied(null), 5000);
  }

  async function act(body: object) {
    setBusy(true); setErr(null);
    const r = await post(body).catch((e) => ({ ok: false, error: (e as Error).message }));
    if (!r.ok) setErr(r.error ?? "ทำไม่สำเร็จ");
    await loadStatus(); await loadPeople();
    setBusy(false);
  }

  async function search() {
    if (!q.trim()) return;
    setSearching(true); setErr(null); setFound(null); setPicked(new Set());
    const r = await post<{ ok: boolean; error?: string; accounts?: IgAccount[] }>({ action: "search", q }).catch((e) => ({ ok: false, error: (e as Error).message, accounts: [] }));
    if (r.ok) setFound({ q: q.trim(), accounts: r.accounts ?? [] });
    else setErr(r.error ?? "ค้นหาไม่สำเร็จ");
    setSearching(false);
  }

  const toggle = (id: string) => setPicked((s) => { const x = new Set(s); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  const chosen = found?.accounts.filter((a) => picked.has(a.id)) ?? [];
  const chosenTotal = chosen.reduce((s, a) => s + (a.followers ?? 0), 0);
  const remain = st ? Math.max(0, st.cap - st.today) : 0;
  const job = st?.job;
  const canResume = job && (job.status === "paused" || job.status === "cap" || job.status === "blocked");
  const cooling = job?.status === "cooldown";
  const sf = st?.safety;

  if (!st) return <div className="empty">กำลังโหลด…</div>;

  return (
    <div className="ig">
      <div className="card ig-top">
        {st.loggedIn
          ? <span className="pill ok"><span className="dot" style={{ background: "var(--good)" }} />เชื่อม IG แล้ว: <b>{st.username}</b></span>
          : <span className="pill warn"><span className="dot" style={{ background: "var(--warning)" }} />{st.window ? "หน้าต่าง IG เปิดอยู่ — รอ login" : "ยังไม่เชื่อม IG"}</span>}
        <span className="ig-muted">วันนี้เก็บไปแล้ว <b className="num">{n(st.today)}</b> / {n(st.cap)} คน</span>
        <div className="ig-bar" style={{ width: 180 }}><i style={{ width: `${Math.min(100, (st.today / st.cap) * 100)}%` }} /></div>
        {sf && <span className={`ig-chip${sf.cooldownUntil ? " bad" : sf.warnings7d ? " warn" : ""}`}>🛡 {sf.cooldownUntil ? `พักถึง ${thTime(sf.cooldownUntil)}` : sf.warnings7d ? `IG เตือน ${sf.warnings7d} ครั้งใน 7 วัน` : "ปลอดภัย"} · {sf.rampNote}</span>}
        <span className="spacer" />
        <button className={`btn${showSafe ? " primary" : ""}`} onClick={() => setShowSafe((v) => !v)}>⚙ ตั้งค่าความปลอดภัย</button>
        <button className="btn" disabled={busy} onClick={() => act({ action: "login" })}>{st.window ? "สลับไปหน้าต่าง IG" : "เปิดหน้าต่าง IG"}</button>
        {showSafe && sf && (
          <div className="ig-safe">
            <div>
              <div className="ig-muted ig-small">เพดานสูงสุดที่ยอมให้ ({n(IG_CAP_MIN)}–{n(IG_CAP_MAX)})</div>
              <div className="row">
                <input type="range" min={IG_CAP_MIN} max={IG_CAP_MAX} step={IG_CAP_STEP} value={sf.settings.maxCap} onChange={(e) => saveSafe({ maxCap: Number(e.target.value) })} />
                <b className="num">{n(sf.settings.maxCap)}</b> คน/วัน
              </div>
              <label className="ig-check"><input type="checkbox" checked={sf.settings.ramp} onChange={(e) => saveSafe({ ramp: e.target.checked })} /> ค่อย ๆ ขยับขึ้นเอง เริ่ม 1,500 → +{IG_CAP_STEP}/วัน ถ้าไม่โดนเตือน</label>
              <div className="ig-muted ig-small">วันนี้ใช้เพดาน {n(st.cap)} คน · {sf.rampNote}</div>
            </div>
            <div>
              <div className="ig-muted ig-small">ชุดกันโดนแบน</div>
              <label className="ig-check"><input type="checkbox" checked={sf.settings.breaks} onChange={(e) => saveSafe({ breaks: e.target.checked })} /> พักยาว 3–8 นาที ทุก ๆ 150–250 คน</label>
              <label className="ig-check"><input type="checkbox" checked={sf.settings.hours} onChange={(e) => saveSafe({ hours: e.target.checked })} /> ทำเฉพาะ 09:00–23:00</label>
              <label className="ig-check"><input type="checkbox" checked={sf.settings.humanScroll} onChange={(e) => saveSafe({ humanScroll: e.target.checked })} /> เลื่อนจังหวะสุ่มเหมือนคนดู</label>
              <div className="ig-muted ig-small">เปิดตลอด: IG เตือน → พัก 24 ชม. (กดทำต่อไม่ได้) · เตือน 2 ครั้งใน 7 วัน → ลดเพดานครึ่งหนึ่ง</div>
            </div>
          </div>
        )}
      </div>

      {!st.loggedIn && (
        <div className="banner">
          <span>ℹ</span>
          <span>กด <b>เปิดหน้าต่าง IG</b> → จะมีหน้าต่าง Chrome แยกเด้งขึ้นมา ให้ login ด้วย<b>บัญชีสำรอง</b>เองครั้งเดียว (โปรแกรมไม่เห็นและไม่เก็บรหัสผ่าน) login เสร็จแล้วหน้านี้จะขึ้น “เชื่อม IG แล้ว” เอง ห้ามปิดหน้าต่างนั้นระหว่างเก็บรายชื่อ</span>
        </div>
      )}
      {err && <div className="banner ig-err"><span>⛔</span><span>{err}</span></div>}

      <div className="ig-grid">
        <div>
          <div className="card">
            <h3 className="ig-h">1. ค้นหาความสนใจ</h3>
            <form className="row" onSubmit={(e) => { e.preventDefault(); search(); }}>
              <input className="input" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="เช่น smartwatch, ครีมกันแดด, อุปกรณ์ตกปลา" disabled={!st.loggedIn || searching} />
              <button className="btn primary" disabled={!st.loggedIn || searching || running || !q.trim()}>{searching ? "กำลังค้นหา…" : "ค้นหาร้าน"}</button>
            </form>
            <div className="ig-muted ig-small">ค้นแล้วโปรแกรมจะเปิดดูจำนวนผู้ติดตามของแต่ละร้านทีละร้าน (ใช้เวลาราว 10–20 วินาที)</div>
          </div>

          <div className="card">
            <h3 className="ig-h">2. ติ๊กเลือกร้านที่จะเก็บผู้ติดตาม</h3>
            {!found && <div className="ig-muted">ค้นหาก่อน แล้วร้านที่เจอจะขึ้นตรงนี้</div>}
            {found && !found.accounts.length && <div className="ig-muted">ไม่เจอร้านจากคำว่า “{found.q}” — ลองคำอื่น</div>}
            {found?.accounts.map((a) => (
              <label key={a.id} className={`ig-acc${picked.has(a.id) ? " on" : ""}${a.isPrivate ? " off" : ""}`}>
                <input type="checkbox" checked={picked.has(a.id)} disabled={a.isPrivate} onChange={() => toggle(a.id)} />
                <span className="ig-av">{a.username.slice(0, 2).toUpperCase()}</span>
                <span className="ig-acc-t">
                  <b>{a.username}{a.isVerified ? " ✔" : ""}</b>
                  <small>{a.isPrivate ? "🔒 บัญชีส่วนตัว — ดูผู้ติดตามไม่ได้" : a.fullName || "—"}</small>
                </span>
                <a className="ig-open" href={profileUrl(a.username)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>เปิดดู ↗</a>
                <span className="ig-acc-n">ผู้ติดตาม<br /><b className="num">{n(a.followers)}</b></span>
              </label>
            ))}
            {found && found.accounts.some((a) => (a.followers ?? 0) > 5000) && (
              <div className="ig-warn">⚠ ร้านที่มีผู้ติดตามเยอะ IG จะให้เลื่อนดูได้แค่บางส่วน — โปรแกรมจะเก็บเท่าที่ IG ยอมแสดง</div>
            )}
            {found && found.accounts.length > 0 && (
              <div className="row" style={{ marginTop: 10 }}>
                <span className="ig-muted ig-small">
                  เลือก {chosen.length} ร้าน · รวมประมาณ {n(chosenTotal)} คน
                  {chosenTotal > remain && <> (เกินที่เหลือวันนี้ {n(remain)} คน → ส่วนที่เหลือเก็บต่อพรุ่งนี้)</>}
                </span>
                <span className="spacer" />
                <button className="btn primary" disabled={!chosen.length || busy || running || cooling || !!sf?.cooldownUntil} onClick={() => act({ action: "start", keyword: found.q, accounts: chosen })}>{sf?.cooldownUntil ? "🔒 พักหลัง IG เตือน" : "▶ เริ่มเก็บ"}</button>
              </div>
            )}
          </div>
        </div>

        <div>
          {job && (
            <div className="card">
              <div className="row" style={{ marginBottom: 6 }}>
                <h3 className="ig-h" style={{ margin: 0 }}>{STATUS_LABEL[job.status]}</h3>
                <span className="ig-muted ig-small">คำค้น “{job.keyword}”</span>
              </div>
              <div className="ig-stats">
                <div><b className="num">{n(job.sources.reduce((s, x) => s + x.got, 0))}</b>ดึงมาแล้ว</div>
                <div><b className="num">{n(job.newPeople)}</b>คนใหม่</div>
                <div><b className="num">{n(st.people)}</b>รายชื่อสะสมทั้งหมด</div>
              </div>
              {job.sources.map((x) => {
                const pct = x.finished ? 100 : x.followers ? Math.min(99, (x.got / x.followers) * 100) : 0;
                return (
                  <div key={x.id} className="ig-src">
                    <div className="row">
                      <b>{x.username}</b>
                      <span className="spacer" />
                      {x.finished ? <span className="pill ok">✓ จบแล้ว</span> : <span className="ig-muted ig-small num">{n(x.got)} / {n(x.followers)}</span>}
                    </div>
                    <div className="ig-bar"><i style={{ width: `${pct}%` }} /></div>
                    {x.note && <div className="ig-muted ig-small">{x.note}</div>}
                  </div>
                );
              })}
              {running && sf?.rest?.kind === "break" && <div className="ig-rest">☕ พักสั้น ๆ ให้เหมือนคนใช้งานจริง — เก็บต่อเองใน {left(sf.rest.until)}</div>}
              {running && sf?.rest?.kind === "hours" && <div className="ig-rest">🌙 นอกเวลา 09:00–23:00 — จะเริ่มเก็บต่อเองตอน {thTime(sf.rest.until)} (เปิดโปรแกรมและหน้าต่าง IG ค้างไว้ถ้าอยากให้เก็บต่อเอง)</div>}
              {job.message && <div className={job.status === "blocked" || cooling ? "ig-bad" : "ig-muted ig-small"}>{job.status === "blocked" || cooling ? "⚠ " : ""}{job.message}{cooling && sf?.cooldownUntil ? ` · เหลืออีก ${left(sf.cooldownUntil)}` : ""}</div>}
              {sf?.halvedNote && <div className="ig-warn">📉 {sf.halvedNote}</div>}
              {running && !sf?.rest && <div className="ig-muted ig-small" style={{ marginTop: 6 }}>เว้นจังหวะ 2–6 วินาทีต่อครั้ง{sf?.toNextBreak != null ? ` · พักยาวรอบถัดไปอีกประมาณ ${n(sf.toNextBreak)} คน` : ""} · ห้ามปิดหน้าต่าง IG</div>}
              <div className="row" style={{ marginTop: 10 }}>
                {(running || cooling) && <button className="btn" disabled={busy} onClick={() => act({ action: "pause" })}>⏸ หยุดชั่วคราว</button>}
                {canResume && <button className="btn primary" disabled={busy || !!sf?.cooldownUntil} title={sf?.cooldownUntil ? "ล็อกไว้จนพักครบ 24 ชั่วโมง" : ""} onClick={() => act({ action: "resume" })}>{sf?.cooldownUntil ? `🔒 ทำต่อได้หลัง ${thTime(sf.cooldownUntil)}` : "▶ ทำต่อจากเดิม"}</button>}
                {(running || canResume || cooling) && <button className="btn danger" disabled={busy} onClick={() => act({ action: "cancel" })}>■ ยกเลิก</button>}
              </div>
            </div>
          )}

          <div className="card">
            <div className="row" style={{ marginBottom: 8 }}>
              <h3 className="ig-h" style={{ margin: 0 }}>ผลลัพธ์ ({n(people?.total ?? 0)} คน)</h3>
              <span className="spacer" />
              <a className="btn" href={`/api/ig/export?format=xlsx&${params()}`}>⬇ Excel</a>
              <a className="btn" href={`/api/ig/export?format=csv&${params()}`}>⬇ CSV</a>
            </div>
            <div className="ig-cap">
              <div className="row" style={{ marginBottom: 8 }}>
                <b>🔗 ส่งต่อ caption link</b>
                <span className="ig-muted" style={{ fontSize: 12 }}>{n(people?.total ?? 0)} ลิงก์ · บรรทัดละลิงก์ · ตามตัวกรองด้านล่าง</span>
                <span className="spacer" />
                <button className="btn primary" disabled={!people?.total} onClick={copyLinks}>📋 คัดลอกทั้งหมด</button>
                <a className="btn" href={`/api/ig/export?format=txt&${params()}`}>⬇ .txt</a>
              </div>
              <textarea readOnly value={links} placeholder="ยังไม่มีลิงก์ — เก็บรายชื่อก่อน หรือลองเปลี่ยนตัวกรอง" onFocus={(e) => e.currentTarget.select()} />
              {copied && <div className="ig-cap-ok">{copied}</div>}
            </div>
            <div className="row" style={{ marginBottom: 8 }}>
              <input className="input" style={{ flex: 1, minWidth: 140 }} value={filterQ} onChange={(e) => setFilterQ(e.target.value)} placeholder="ค้นหาชื่อ…" />
              <select className="input" value={kw} onChange={(e) => setKw(e.target.value)}>
                <option value="">ทุกคำค้น</option>
                {people?.keywords.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <label className="ig-check"><input type="checkbox" checked={publicOnly} onChange={(e) => setPublicOnly(e.target.checked)} /> เฉพาะบัญชีสาธารณะ</label>
            </div>
            {!people?.rows.length ? (
              <div className="empty">{people?.all ? "ไม่มีรายชื่อที่ตรงกับตัวกรอง" : "ยังไม่มีรายชื่อ — ค้นหาและเลือกร้านทางซ้ายเพื่อเริ่มเก็บ"}</div>
            ) : (
              <div className="table-scroll ig-table">
                <table>
                  <thead><tr><th>ชื่อผู้ใช้</th><th>ชื่อที่แสดง</th><th>มาจากร้าน</th><th>บัญชี</th></tr></thead>
                  <tbody>
                    {people.rows.map((p) => (
                      <tr key={p.username}>
                        <td><a href={profileUrl(p.username)} target="_blank" rel="noreferrer">{p.username}</a>{p.isVerified ? " ✔" : ""}</td>
                        <td>{p.fullName || "—"}</td>
                        <td>{p.sources.length > 1 ? <span className="pill warn" title={p.sources.join(", ")}>{p.sources.length} ร้าน</span> : p.sources[0]}</td>
                        <td>{p.isPrivate ? "ส่วนตัว 🔒" : "สาธารณะ"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {people && people.total > people.rows.length && <div className="ig-muted ig-small" style={{ marginTop: 6 }}>แสดง {n(people.rows.length)} แถวแรก — ดาวน์โหลด Excel/CSV เพื่อดูครบทั้ง {n(people.total)} คน</div>}
            <div className="ig-muted ig-small" style={{ marginTop: 6 }}>กดชื่อผู้ใช้เพื่อเปิดหน้าโปรไฟล์ใน IG · รายชื่อสะสมไว้ ไม่หายเมื่อปิดโปรแกรม · คนที่ติดตามหลายร้านขึ้นก่อน</div>
          </div>
        </div>
      </div>
    </div>
  );
}
