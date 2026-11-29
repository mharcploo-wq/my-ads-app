import "server-only";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { randomUUID } from "crypto";
import { findPages, keywordAds, keywordLooseAds, openBrowser, pageAds, parsePasted } from "./adLibrary";
import { runCreator } from "./creator";
import type {
  Angle, Competitor, CompetitorAd, CompetitorCopy, CompetitorScan, CompetitorsState, CompetitorSummary, CopyInterest,
  HitText, KeywordHit, KeywordIdeas, KeywordScan, Longest, PageCandidate, PastRound, SummaryRow,
} from "./competitorsTypes";

/** หน้าวิเคราะห์คู่แข่ง — เก็บค่าตั้ง + ผลสแกนรอบล่าสุดใน data/competitors.json (ข้อมูลสาธารณะจาก Ad Library ไม่มี token)
 *  สแกนเมื่อกดปุ่มเท่านั้น · ทำทีละเจ้า พักระหว่างเจ้า (ไม่ยิง Ad Library ถี่) · สแกนเสร็จ → Claude สรุปต่อทันที */

const FILE = path.join(process.cwd(), "data", "competitors.json");
const MAX_COMPETITORS = 15;
const MAX_KEYWORDS = 8;
const PAUSE_MS = 2500;

type Stored = Omit<CompetitorsState, "running">;
type Running = CompetitorsState["running"];

const DEFAULTS: Stored = {
  business: "รับเขียนโปรแกรม เว็บไซต์ AI และรับสร้างระบบ ERP ในประเทศไทย · เพจ Top Tech-Inter",
  competitors: [
    { pageId: "960716580449858", name: "JND WEB" },
    { pageId: "1102870896248239", name: "Limitcode Studio" },
    { pageId: "1131533303381815", name: "ByteMatrix" },
    { pageId: "1140231909163752", name: "Devy" },
    { pageId: "377393268800929", name: "iReadCustomer" },
  ],
  keywords: ["รับเขียนโปรแกรม", "ระบบ ERP"],
  scans: {},
  keywordScans: [],
  hits: [],
  lastScan: null,
  summary: null,
  summaryError: null,
  copy: null,
  copyError: null,
  keywordIdeas: null,
  keywordIdeasError: null,
  hitsJudge: null,
  hitsJudgeError: null,
};

const gc = globalThis as unknown as { __adsCompetitorsRun?: Running };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

async function load(): Promise<Stored> {
  try {
    const raw = JSON.parse(await fs.readFile(FILE, "utf8")) as Partial<Stored>;
    return {
      ...DEFAULTS,
      ...raw,
      competitors: Array.isArray(raw.competitors) ? raw.competitors : DEFAULTS.competitors,
      keywords: Array.isArray(raw.keywords) ? raw.keywords : DEFAULTS.keywords,
      scans: raw.scans && typeof raw.scans === "object" ? raw.scans : {},
      keywordScans: Array.isArray(raw.keywordScans) ? raw.keywordScans : [],
      hits: Array.isArray(raw.hits) ? raw.hits : [],
    };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

async function save(s: Stored) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  await fs.writeFile(FILE + ".tmp", JSON.stringify(s), "utf8");
  await fs.rename(FILE + ".tmp", FILE);
}

/** แก้ไฟล์ทีละคำขอ (สแกนเบื้องหลังกับการแก้ค่าตั้งไม่ทับกัน) */
const update = (fn: (s: Stored) => void) => serial(async () => { const s = await load(); fn(s); await save(s); return s; });

function longestOf(ads: CompetitorAd[]): Longest | null {
  const dated = ads.filter((a) => a.start).sort((a, b) => a.start!.localeCompare(b.start!));
  const a = dated[0];
  if (!a) return null;
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(a.start! + "T00:00:00+07:00")) / 86_400_000));
  return { id: a.id, start: a.start!, days, text: a.body.split("\n")[0].slice(0, 120) };
}

function view(s: Stored): CompetitorsState {
  const scans = Object.fromEntries(Object.entries(s.scans).map(([k, v]) => [k, { ...v, longest: v.status === "ok" ? longestOf(v.ads) : null }]));
  const seen = seenPages(s);
  const hits = s.hits.map(({ texts: _t, ...h }) => (seen.has(h.pageId) ? { ...h, seen: true } : h))   // ตัดข้อความแอดออก (หนัก · หน้าเว็บถามซ้ำทุก 3 วิ)
    .sort((a, b) => Number(!!a.seen) - Number(!!b.seen));   // เพจใหม่ขึ้นก่อน (sort คงลำดับเดิมในกลุ่มเดียวกัน)
  const { past: _p, ...rest } = s;
  return { ...rest, scans, hits, othersReady: othersOf(s).length, pastRounds: s.past?.length ?? 0, running: gc.__adsCompetitorsRun ?? null };
}

/* ---------------- รอบก่อนที่ถูกล้าง (ห้ามซ้ำ + ต้องดีกว่า · ผู้ใช้สั่ง 29/11) ---------------- */

const PAST_KEEP = 3;
const seenPages = (s: Stored) => new Set((s.past ?? []).flatMap((p) => p.pages.map((x) => x.pageId)));

/** สรุปรอบปัจจุบันก่อนล้าง · ไม่มีอะไรให้จำ = null */
function pastOf(s: Stored): PastRound | null {
  const pages = new Map<string, string>();
  for (const c of s.competitors) pages.set(c.pageId, c.name);
  for (const h of s.hits) if (h.verdict === "yes") pages.set(h.pageId, h.name);
  const sets = s.copy?.sets ?? [];
  const r: PastRound = {
    at: now(),
    keywords: [...s.keywords],
    pages: [...pages].slice(0, 30).map(([pageId, name]) => ({ pageId, name })),
    angles: (s.summary?.angles ?? []).map((a) => a.title),
    copies: sets.map((x) => ({ angle: x.angle, headline: x.headline, firstLine: x.primary.split("\n")[0].slice(0, 120) })),
    images: sets.map((x) => x.image?.scene ?? "").filter(Boolean),
    videos: sets.map((x) => x.video?.story ?? "").filter(Boolean),
  };
  return r.keywords.length || r.pages.length || r.angles.length || r.copies.length ? r : null;
}

/** ส่งให้ Claude ทุกขั้น — ของรอบก่อน ห้ามซ้ำ (ว่าง = ไม่มีรอบก่อน) */
const previousRounds = (s: Stored) => (s.past ?? []).map((p) => ({
  cleared_on: p.at.slice(0, 10),
  keywords: p.keywords,
  competitor_pages: p.pages.map((x) => x.name),
  angles: p.angles,
  ad_copies: p.copies.map((c) => ({ angle: c.angle, headline: c.headline, first_line: c.firstLine })),
  image_scenes: p.images,
  video_stories: p.videos,
}));

export async function getCompetitors(): Promise<CompetitorsState> {
  return view(await load());
}

/* ---------------- ค่าตั้ง ---------------- */

export interface ConfigInput { business?: unknown; competitors?: unknown; keywords?: unknown }

export async function saveConfig(input: ConfigInput): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const business = typeof input.business === "string" ? input.business.trim() : null;
  if (business !== null && business.length > 1000) return { ok: false, error: "คำอธิบายธุรกิจยาวเกิน 1,000 ตัวอักษร" };

  let competitors: Competitor[] | null = null;
  if (input.competitors !== undefined) {
    if (!Array.isArray(input.competitors)) return { ok: false, error: "รายชื่อคู่แข่งไม่ถูกต้อง" };
    competitors = [];
    for (const c of input.competitors as Record<string, unknown>[]) {
      const pageId = String(c?.pageId ?? "").trim(), name = String(c?.name ?? "").trim().slice(0, 120);
      if (!/^\d{5,20}$/.test(pageId) || !name) return { ok: false, error: "คู่แข่งต้องมี page_id (ตัวเลข) และชื่อ" };
      if (!competitors.some((x) => x.pageId === pageId)) competitors.push({ pageId, name });
    }
    if (competitors.length > MAX_COMPETITORS) return { ok: false, error: `ใส่คู่แข่งได้ไม่เกิน ${MAX_COMPETITORS} เจ้า (สแกนนานและยิง Ad Library ถี่เกินไป)` };
  }

  let keywords: string[] | null = null;
  if (input.keywords !== undefined) {
    if (!Array.isArray(input.keywords)) return { ok: false, error: "คำค้นไม่ถูกต้อง" };
    keywords = [...new Set((input.keywords as unknown[]).map((k) => String(k ?? "").replace(/["“”]/g, "").trim()).filter(Boolean))];
    if (keywords.some((k) => k.length < 2 || k.length > 60)) return { ok: false, error: "คำค้นต้องยาว 2–60 ตัวอักษร" };
    if (keywords.length > MAX_KEYWORDS) return { ok: false, error: `ใส่คำค้นได้ไม่เกิน ${MAX_KEYWORDS} คำ` };
  }

  const s = await update((s) => {
    if (business !== null) s.business = business;
    if (competitors) {
      s.competitors = competitors;
      const keep = new Set(competitors.map((c) => c.pageId));
      for (const k of Object.keys(s.scans)) if (!keep.has(k)) delete s.scans[k];
      s.hits = s.hits.filter((h) => !keep.has(h.pageId));
      for (const c of competitors) if (s.scans[c.pageId]) s.scans[c.pageId].name = c.name;
    }
    if (keywords) s.keywords = keywords;
  });
  return { ok: true, state: view(s) };
}

/* ---------------- 🗑 ล้างข้อมูล ---------------- */

const BACKUPS_KEEP = 3;
const BACKUP_RE = /^competitors\.backup-\d{8}-\d{6}\.json$/;

/** เก็บสำเนาไฟล์ก่อนล้าง → data/competitors.backup-YYYYMMDD-HHmmss.json · เหลือแค่ 3 ชุดล่าสุด
 *  ไม่มีปุ่มกู้คืนในหน้าเว็บ (ผู้ใช้เลือก 29/11) — กดพลาดให้คัดลอกสำเนากลับเป็น competitors.json */
async function backupFile() {
  try { await fs.access(FILE); } catch { return; }
  const t = new Date(Date.now() + 7 * 3_600_000).toISOString();   // เวลาไทย
  const stamp = `${t.slice(0, 10).replaceAll("-", "")}-${t.slice(11, 19).replaceAll(":", "")}`;
  const dir = path.dirname(FILE);
  await fs.copyFile(FILE, path.join(dir, `competitors.backup-${stamp}.json`));
  const old = (await fs.readdir(dir)).filter((f) => BACKUP_RE.test(f)).sort().reverse().slice(BACKUPS_KEEP);
  await Promise.all(old.map((f) => fs.unlink(path.join(dir, f)).catch(() => undefined)));
}

/** ล้างทุกอย่างในหน้า รวม "ธุรกิจของเรา" (ผู้ใช้สั่ง 29/11 รอบ 2 · 1B) — คู่แข่ง คำค้น ผลสแกน/ผลค้น สรุป คำโฆษณา + prompt ภาพ/คลิป
 *  จำสรุปรอบนี้ไว้ใน past (3 รอบล่าสุด) ให้ Claude รอบหน้าไม่ซ้ำ + ต้องดีกว่า · forget = ลืมของเดิมทั้งหมดด้วย
 *  คีย์/รุ่น Claude อยู่แท็บเชื่อมต่อ API ไม่เกี่ยว · ห้ามระหว่างมีงานเบื้องหลัง */
export async function clearAll(forget = false): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  if (gc.__adsCompetitorsRun) return { ok: false, error: busyText() };
  try {
    const s = await serial(async () => {
      const old = await load();
      await backupFile();
      const round = pastOf(old);
      const past = forget ? [] : [...(round ? [round] : []), ...(old.past ?? [])].slice(0, PAST_KEEP);
      // ใส่คู่แข่ง/คำค้นเป็น [] ตรง ๆ — ถ้าไม่มีไฟล์ load() จะคืนรายการตั้งต้น 5 เจ้า
      const fresh: Stored = { ...structuredClone(DEFAULTS), business: "", competitors: [], keywords: [], past };
      await save(fresh);
      return fresh;
    });
    return { ok: true, state: view(s) };
  } catch (e) {
    return { ok: false, error: `ล้างข้อมูลไม่สำเร็จ: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/* ---------------- งานเบื้องหลัง (สแกน / สรุป) — ทีละงาน ---------------- */

function begin(kind: NonNullable<Running>["kind"], step: string): boolean {
  if (gc.__adsCompetitorsRun) return false;
  gc.__adsCompetitorsRun = { kind, step, startedAt: now() };
  return true;
}
const step = (t: string) => { if (gc.__adsCompetitorsRun) gc.__adsCompetitorsRun.step = t; };
const BUSY = { scan: "กำลังสแกนอยู่", summary: "Claude กำลังสรุปอยู่", copy: "Claude กำลังคิดคำโฆษณาอยู่", image: "Claude กำลังคิด prompt ภาพอยู่", video: "Claude กำลังคิด prompt คลิปอยู่", keywords: "Claude กำลังคิดคำค้นอยู่", find: "กำลังหาคู่แข่งจากคำค้นอยู่" } as const;
const busyText = () => `${BUSY[gc.__adsCompetitorsRun?.kind ?? "scan"]} — รอให้เสร็จก่อน`;

/** เทียบรอบก่อน: ใหม่ = id ที่รอบก่อนไม่มี · หายไป = id รอบก่อนที่รอบนี้ไม่มี (รอบก่อนต้องอ่านได้จริงถึงจะเทียบ) */
function diff(prev: CompetitorScan | undefined, ads: CompetitorAd[]) {
  if (!prev || prev.status === "error") return { newIds: [], gone: 0 };
  const before = new Set(prev.ads.map((a) => a.id)), after = new Set(ads.map((a) => a.id));
  return { newIds: ads.filter((a) => !before.has(a.id)).map((a) => a.id), gone: [...before].filter((id) => !after.has(id)).length };
}

export async function startScan(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!s.competitors.length && !s.keywords.length) return { ok: false, error: "ยังไม่มีคู่แข่งหรือคำค้นให้สแกน" };
  if (!begin("scan", "กำลังเปิด Chrome…")) return { ok: false, error: busyText() };
  void runScan().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(s) };
}

async function runScan() {
  const cfg = await load();
  let browser;
  try {
    browser = await openBrowser();
  } catch (e) {
    await update((s) => { s.lastScan = { at: now(), error: (e as Error).message }; });
    return;
  }
  let failed = 0;
  try {
    for (const [i, c] of cfg.competitors.entries()) {
      step(`สแกน ${c.name} (${i + 1}/${cfg.competitors.length})`);
      const r = await pageAds(browser, c.pageId);
      await update((s) => {
        if (!s.competitors.some((x) => x.pageId === c.pageId)) return;   // ถูกลบระหว่างสแกน
        const prev = s.scans[c.pageId];
        if (!r.ok) {
          failed++;
          s.scans[c.pageId] = { pageId: c.pageId, name: c.name, status: "error", source: "auto", at: now(), total: null, ads: [], error: r.error, newIds: [], gone: 0 };
          return;
        }
        s.scans[c.pageId] = {
          pageId: c.pageId, name: c.name, status: r.ads.length ? "ok" : "none", source: "auto", at: now(),
          total: r.total, ads: r.ads, error: null, ...diff(prev, r.ads),
        };
      });
      await sleep(PAUSE_MS);
    }

    await searchKeywords(browser, cfg);
    await update((s) => {
      s.lastScan = {
        at: now(),
        error: failed && failed === cfg.competitors.length ? "ดึงไม่ได้ทุกเจ้า — ดูเหตุผลที่แต่ละเจ้า แล้วใช้ช่องวางเอง" : null,
      };
    });
  } finally {
    await browser.close().catch(() => {});
  }
  step("Claude กำลังสรุป…");
  await runSummary();
}

/** ค้นทุกคำค้นใน Ad Library → เพจที่ยังไม่ได้เป็นคู่แข่ง (ใช้ทั้ง 🔄 รีเฟรช และ 🔍 หาคู่แข่งจากคำค้น)
 *  เพจที่ Claude เคยคัดแล้วเก็บป้าย ✅/⚪ เดิมไว้ · เพจที่เพิ่งเจอ = ยังไม่ได้คัด (ผู้ใช้สั่ง 28/11)
 *  คืนจำนวนเพจที่ยังไม่ได้คัด */
async function searchKeywords(browser: Awaited<ReturnType<typeof openBrowser>>, cfg: Stored): Promise<number> {
  const hits = new Map<string, KeywordHit>();
  const kwScans: KeywordScan[] = [];
  const mine = new Set(cfg.competitors.map((c) => c.pageId));
  for (const [i, k] of cfg.keywords.entries()) {
    step(`ค้นคำ "${k}" (${i + 1}/${cfg.keywords.length})`);
    let r = await keywordAds(browser, k);
    let loose = false;
    if (r.ok && !r.ads.length) {   // วลีตรงตัวไม่เจอ → ค้นแบบมีครบทุกคำ
      await sleep(PAUSE_MS);
      step(`ค้นคำ "${k}" แบบหลวม (${i + 1}/${cfg.keywords.length})`);
      const r2 = await keywordLooseAds(browser, k);
      if (r2.ok) { r = r2; loose = true; }
    }
    kwScans.push({ keyword: k, at: now(), total: r.ok ? r.total : null, error: r.ok ? null : r.error, ...(loose ? { loose } : {}) });
    if (r.ok) for (const a of r.ads) {
      if (!a.pageId || mine.has(a.pageId)) continue;
      const h = hits.get(a.pageId) ?? { pageId: a.pageId, name: a.pageName, ads: 0, keyword: k, sample: a.body.split("\n")[0].slice(0, 140), texts: [] as HitText[] };
      h.ads++;
      if (a.body.trim() && (h.texts?.length ?? 0) < TEXTS_PER_HIT && !h.texts?.some((t) => t.text === clip(a.body, 900)))
        h.texts?.push({ text: clip(a.body, 900), start: a.start, cta: a.cta });
      hits.set(a.pageId, h);
    }
    await sleep(PAUSE_MS);
  }
  const s = await update((s) => {
    const keep = new Set(s.competitors.map((c) => c.pageId));
    const old = new Map(s.hits.filter((h) => h.verdict).map((h) => [h.pageId, h]));
    s.keywordScans = kwScans;
    const seen = seenPages(s);   // เพจที่เคยเจอรอบก่อน (ที่ถูกล้าง) ไปไว้ท้าย — เพจใหม่ขึ้นก่อน + Claude คัดก่อน
    s.hits = [...hits.values()].filter((h) => !keep.has(h.pageId))
      .sort((a, b) => Number(seen.has(a.pageId)) - Number(seen.has(b.pageId)) || b.ads - a.ads).map((h) => {
      const o = old.get(h.pageId);
      return o ? { ...h, verdict: o.verdict, why: o.why } : h;
    });
    s.hitsJudgeError = null;
  });
  return s.hits.filter((h) => !h.verdict).length;
}

/* ---------------- 🔍 หาคู่แข่งจากคำค้น (ค้นคำค้นอย่างเดียว → Claude คัดเพจ) ---------------- */

const HITS_FOR_JUDGE = 200;   // ค้นแบบหลวม 8 คำเจอได้ ~180 เพจ (28/11) — คัดให้ครบ ไม่ทิ้งคู่แข่งจริงที่มีแอดน้อยไว้ท้าย

export async function startFind(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!s.keywords.length && !s.business.trim()) return { ok: false, error: "ใส่และบันทึก \"ธุรกิจของเรา\" ก่อน — AI ใช้คิดคำค้นเพื่อหาคู่แข่ง" };
  if (!begin("find", s.keywords.length ? "กำลังเปิด Chrome…" : "Claude กำลังคิดคำค้นจากธุรกิจของเรา…")) return { ok: false, error: busyText() };
  void runFind().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(s) };
}

/** ยังไม่มีคำค้น → Claude คิดจากธุรกิจ (ปุ่ม ✨ เดิม) แล้วใช้ทั้งหมดเป็นคำค้น (ผู้ใช้สั่ง 29/11 · flow ขั้น ②) */
async function autoKeywords(): Promise<boolean> {
  await runKeywordIdeas();
  const s = await load();
  const words = [...new Set((s.keywordIdeas?.items ?? []).map((x) => x.keyword.replace(/["“”]/g, "").trim()))]
    .filter((k) => k.length >= 2 && k.length <= 60).slice(0, MAX_KEYWORDS);
  if (!words.length) {
    await update((x) => { x.hitsJudgeError = `Claude คิดคำค้นไม่สำเร็จ: ${x.keywordIdeasError ?? "ไม่ได้คำค้นกลับมา"}`; });
    return false;
  }
  await update((x) => { x.keywords = words; });
  return true;
}

async function runFind() {
  if (!(await load()).keywords.length && !(await autoKeywords())) return;
  step("กำลังเปิด Chrome…");
  const cfg = await load();
  let browser;
  try {
    browser = await openBrowser();
  } catch (e) {
    await update((s) => { s.hitsJudgeError = (e as Error).message; });
    return;
  }
  let fresh = 0;
  try {
    fresh = await searchKeywords(browser, cfg);
  } catch (e) {
    await update((s) => { s.hitsJudgeError = `ค้นคำค้นไม่จบ: ${(e as Error).message}`; });
    return;
  } finally {
    await browser.close().catch(() => {});
  }
  if (!fresh) return;   // ทุกเพจมีป้ายแล้ว → ไม่ต้องเสียค่า Claude
  step(`Claude กำลังคัด ${Math.min(fresh, HITS_FOR_JUDGE)} เพจที่เพิ่งเจอ…`);
  await runJudge();
}

/** Claude คัดเพจที่ยังไม่มีป้าย — ไม่เปลี่ยนรายการเพจ แค่ติดป้าย yes/no + เหตุผล (คัดไม่ได้ = รายการเดิมยังอยู่) */
async function runJudge() {
  const s = await load();
  const pages = s.hits.filter((h) => !h.verdict).slice(0, HITS_FOR_JUDGE);
  const input = {
    business: s.business,
    competitors: s.competitors.map((c) => c.name),
    pages: pages.map((h) => ({ page_id: h.pageId, page: h.name, keyword: h.keyword, ads: h.ads, first_line: h.sample })),
  };
  try {
    const r = await runWithFile<{ success: boolean; error: string | null; model?: string; pages?: { page_id: string; competitor: boolean; why: string }[] }>(
      "--competitors-judge-json", input, 300_000);
    if (!r.success) {
      await update((x) => { x.hitsJudgeError = r.error ?? "Claude คัดเพจไม่สำเร็จ"; });
      return;
    }
    const got = new Map((r.pages ?? []).map((p) => [p.page_id, p]));
    await update((x) => {
      x.hits = x.hits.map((h) => {
        const p = got.get(h.pageId);
        return p ? { ...h, verdict: p.competitor ? "yes" : "no", why: p.why } : h;
      });
      x.hitsJudge = { at: now(), model: r.model ?? "" };
      x.hitsJudgeError = null;
    });
  } catch (e) {
    await update((x) => { x.hitsJudgeError = (e as Error).message; });
  }
}

export async function startSummary(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  if (!begin("summary", "Claude กำลังสรุป…")) return { ok: false, error: busyText() };
  void runSummary().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(await load()) };
}

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) + "…" : t);

const ADS_PER_COMPETITOR = 15;
const TEXTS_PER_HIT = 3;      // ข้อความแอดที่เก็บต่อเพจจากคำค้น (ผู้ใช้เลือก 29/11)
const OTHERS_MAX = 15;        // เพจ ✅ จากคำค้นที่ส่งให้ Claude สูงสุด
/** เพจที่ Claude คัดว่า ✅ น่าจะคู่แข่ง · ยังไม่ได้เพิ่มเป็นคู่แข่ง · มีข้อความแอดเก็บไว้ (flow: สแกนคำค้น → ขั้น ④ สรุป) */
function othersOf(s: Stored): KeywordHit[] {
  const mine = new Set(s.competitors.map((c) => c.pageId));
  return s.hits.filter((h) => h.verdict === "yes" && !mine.has(h.pageId) && h.texts?.length).slice(0, OTHERS_MAX);
}
const withAdsOf = (s: Stored) =>
  s.competitors.map((c) => s.scans[c.pageId]).filter((x): x is CompetitorScan => !!x && x.status === "ok" && x.ads.length > 0);

/** แอดคู่แข่งที่ส่งให้ Claude (ทั้งปุ่มสรุปและปุ่มคิดคำโฆษณา) */
const adsInput = (s: Stored, withAds: CompetitorScan[]) => ({
  business: s.business,
  competitors: withAds.map((c) => ({
    page_id: c.pageId, name: c.name, active_ads: c.total ?? c.ads.length,
    ads: c.ads.slice(0, ADS_PER_COMPETITOR).map((a) => ({ start: a.start, text: clip(a.body, 900), title: a.title, cta: a.cta, copies: a.copies })),
  })),
  competitors_without_ads: s.competitors.filter((c) => s.scans[c.pageId]?.status === "none").map((c) => c.name),
  other_advertisers: othersOf(s).map((h) => ({ page_id: h.pageId, name: h.name, found_by_keyword: h.keyword, ads: h.texts ?? [] })),
  previous_rounds: previousRounds(s),
});
const NO_ADS = "ยังไม่มีแอดให้ Claude อ่าน — ทำขั้น ③ สแกน Ad Library ก่อน (หรือกด 🔍 ให้ AI หาคู่แข่ง แล้วสแกน)";

/** เขียนข้อมูลลงไฟล์ชั่วคราว → เรียก server.py → ลบไฟล์ */
async function runWithFile<T>(flag: string, input: unknown, timeout: number): Promise<T> {
  const tmp = path.join(os.tmpdir(), `ads-competitors-${randomUUID()}`);
  await fs.mkdir(tmp, { recursive: true });
  try {
    const file = path.join(tmp, "competitors.json");
    await fs.writeFile(file, JSON.stringify(input), "utf8");
    return await runCreator<T>("claude", [flag, file], timeout);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

async function runSummary() {
  const s = await load();
  const withAds = withAdsOf(s);
  const others = othersOf(s).length;
  if (!withAds.length && !others) {
    await update((x) => { x.summary = null; x.summaryError = NO_ADS; });
    return;
  }
  try {
    const r = await runWithFile<{ success: boolean; error: string | null; model?: string; rows?: { page_id: string; hooks: string[]; offer: string }[]; angles?: Angle[]; note?: string; better?: string }>(
      "--competitors-summary-json", adsInput(s, withAds), 150_000);
    if (!r.success) {
      await update((x) => { x.summaryError = r.error ?? "Claude สรุปไม่สำเร็จ"; });
      return;
    }
    const names = new Map(withAds.map((c) => [c.pageId, c.name]));
    const rows: SummaryRow[] = (r.rows ?? []).filter((x) => names.has(x.page_id)).map((x) => ({ pageId: x.page_id, name: names.get(x.page_id)!, hooks: x.hooks, offer: x.offer }));
    const summary: CompetitorSummary = { at: now(), model: r.model ?? "", rows, angles: r.angles ?? [], note: r.note ?? "", others, better: s.past?.length ? r.better ?? "" : "" };
    await update((x) => { x.summary = summary; x.summaryError = null; });
  } catch (e) {
    await update((x) => { x.summaryError = (e as Error).message; });
  }
}

/* ---------------- ✨ ให้ Claude คิดคำค้น ---------------- */

const HITS_FOR_KEYWORDS = 40;

export async function startKeywordIdeas(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!s.business.trim()) return { ok: false, error: "ใส่คำอธิบาย \"ธุรกิจของเรา\" ก่อน — Claude ใช้คิดคำค้น" };
  if (!begin("keywords", "Claude กำลังคิดคำค้น…")) return { ok: false, error: busyText() };
  void runKeywordIdeas().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(await load()) };
}

async function runKeywordIdeas() {
  const s = await load();
  const input = {
    business: s.business,
    competitors: s.competitors.map((c) => c.name),
    keywords: s.keywords,
    competitor_ads: withAdsOf(s).map((c) => ({ page: c.name, first_lines: c.ads.slice(0, 3).map((a) => a.body.split("\n")[0].slice(0, 140)) })),
    previous_rounds: previousRounds(s),
    found_last_time: s.hits.slice(0, HITS_FOR_KEYWORDS).map((h) => ({ page: h.name, keyword: h.keyword, ads: h.ads, first_line: h.sample, ...(h.verdict ? { claude_said_competitor: h.verdict === "yes" } : {}) })),
  };
  try {
    const r = await runWithFile<{ success: boolean; error: string | null; model?: string; keywords?: { keyword: string; why: string }[]; noise?: string }>(
      "--competitors-keywords-json", input, 120_000);
    if (!r.success) {
      await update((x) => { x.keywordIdeasError = r.error ?? "Claude คิดคำค้นไม่สำเร็จ"; });
      return;
    }
    const ideas: KeywordIdeas = { at: now(), model: r.model ?? "", items: r.keywords ?? [], noise: r.noise ?? "" };
    await update((x) => { x.keywordIdeas = ideas; x.keywordIdeasError = null; });
  } catch (e) {
    await update((x) => { x.keywordIdeasError = (e as Error).message; });
  }
}

/* ---------------- ✨ คิดความสนใจ + คำโฆษณา 5 ชุด ---------------- */

export async function startCopy(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!withAdsOf(s).length && !othersOf(s).length) return { ok: false, error: NO_ADS };
  if (!begin("copy", s.summary ? "Claude กำลังคิดความสนใจ + คำโฆษณา…" : "ยังไม่มีผลสรุป — Claude กำลังสรุปขั้น ④ ให้ก่อน…")) return { ok: false, error: busyText() };
  void runCopy().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(await load()) };
}

type CopyOut = {
  success: boolean; error: string | null; model?: string; why?: string; interests?: CopyInterest[]; missed?: string[];
  reach?: { lower: number; upper: number } | null; search_error?: string | null; better?: string;
  ads?: { kind: string; angle: string; primary: string; headline: string; description: string; cta: string; cta_label: string; why: string }[];
};

async function runCopy() {
  if (!(await load()).summary) {   // flow: ④ สรุป → ⑤ คำโฆษณา · สรุปไม่ได้ก็คิดต่อ (Claude หามุมเอง)
    await runSummary();
    step("Claude กำลังคิดความสนใจ + คำโฆษณา…");
  }
  const s = await load();
  const withAds = withAdsOf(s);
  const others = othersOf(s);
  // มุมจากผลสรุปเดิม (ถ้ามี) → 3 ชุดแรกเล่นตามมุมเหล่านี้ · ไม่มีก็ให้ Claude หามุมเอง
  const input = { ...adsInput(s, withAds), earlier_summary: s.summary ? { angles: s.summary.angles, note: s.summary.note } : null };
  try {
    const r = await runWithFile<CopyOut>("--competitors-copy-json", input, 240_000);
    if (!r.success) {
      await update((x) => { x.copyError = r.error ?? "Claude คิดคำโฆษณาไม่สำเร็จ"; });
      return;
    }
    const copy: CompetitorCopy = {
      at: now(), model: r.model ?? "", why: r.why ?? "",
      adsUsed: withAds.reduce((n, c) => n + Math.min(c.ads.length, ADS_PER_COMPETITOR), 0) + others.reduce((n, h) => n + (h.texts?.length ?? 0), 0),
      interests: r.interests ?? [], missed: r.missed ?? [], reach: r.reach ?? null, searchError: r.search_error ?? null,
      better: s.past?.length ? r.better ?? "" : "",
      sets: (r.ads ?? []).map((a) => ({
        kind: a.kind === "fix" ? "fix" : "new", angle: a.angle, primary: a.primary, headline: a.headline,
        description: a.description, cta: a.cta, ctaLabel: a.cta_label, why: a.why,
      })),
    };
    await update((x) => { x.copy = copy; x.copyError = null; });
  } catch (e) {
    await update((x) => { x.copyError = (e as Error).message; });
  }
}

/* ---------------- 🎨 prompt ภาพประกอบ 5 ชุด (ไม่สร้างภาพ · ไม่แตะ Meta) ---------------- */

export async function startImages(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!s.copy?.sets.length) return { ok: false, error: "ยังไม่มีคำโฆษณาให้คิดภาพ — กด ✨ คิดคำโฆษณาก่อน" };
  if (!begin("image", "Claude กำลังคิด prompt ภาพ 5 ชุด…")) return { ok: false, error: busyText() };
  void runImages().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(await load()) };
}

type ImageOut = {
  success: boolean; error: string | null; model?: string;
  images?: { scene: string; square: string; story: string; avoid: string; space_square: string; space_story: string }[];
};

async function runImages() {
  const s = await load();
  const c = s.copy;
  if (!c) return;
  const at = c.at;   // ผูกกับคำโฆษณารอบนี้ — ถ้าระหว่างรอมีรอบใหม่ ไม่เขียนทับ
  const input = {
    business: s.business,
    sets: c.sets.map((x) => ({ kind: x.kind, angle: x.angle, primary: x.primary, headline: x.headline, description: x.description })),
    previous_rounds: previousRounds(s),
  };
  try {
    const r = await runWithFile<ImageOut>("--competitors-image-json", input, 240_000);
    await update((x) => {
      if (!x.copy || x.copy.at !== at) return;
      if (!r.success) { x.copy.imagesError = r.error ?? "Claude คิด prompt ภาพไม่สำเร็จ"; return; }
      const imgs = r.images ?? [];
      x.copy.sets = x.copy.sets.map((set, i) => {
        const m = imgs[i];
        // ช็อต 1 ของคลิปใช้ภาพ 9:16 รอบเดิมเป็นเฟรมแรก → ภาพใหม่ = ล้าง prompt คลิปเดิม
        return { ...set, video: null, image: m ? { scene: m.scene, square: m.square, story: m.story, avoid: m.avoid, spaceSquare: m.space_square, spaceStory: m.space_story } : null };
      });
      x.copy.imagesAt = now(); x.copy.imagesModel = r.model ?? ""; x.copy.imagesError = null;
      x.copy.videosAt = null; x.copy.videosModel = null; x.copy.videosError = null;
    });
  } catch (e) {
    await update((x) => { if (x.copy && x.copy.at === at) x.copy.imagesError = (e as Error).message; });
  }
}

/* ---------------- 🎬 prompt คลิป 16 วิ (2 ช็อต × 8 วิ · ไม่สร้างคลิป · ไม่แตะ Meta) ---------------- */

export async function startVideos(): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  const s = await load();
  if (!s.copy?.sets.length) return { ok: false, error: "ยังไม่มีคำโฆษณา — กด ✨ คิดคำโฆษณาก่อน" };
  if (!s.copy.imagesAt || !s.copy.sets.some((x) => x.image?.story)) return { ok: false, error: "กด 🎨 คิด prompt ภาพก่อน — ช็อต 1 ใช้ภาพ 9:16 นั้นเป็นเฟรมแรก" };
  if (!begin("video", "Claude กำลังคิด prompt คลิป 16 วิ 5 ชุด…")) return { ok: false, error: busyText() };
  void runVideos().catch(() => {}).finally(() => { gc.__adsCompetitorsRun = null; });
  return { ok: true, state: view(await load()) };
}

type VideoOut = {
  success: boolean; error: string | null; model?: string;
  videos?: ({ story: string; shots: { goal: string; frame: string | null; line: string; prompt: string; caption: string }[]; avoid: string } | null)[];
};

async function runVideos() {
  const s = await load();
  const c = s.copy;
  if (!c) return;
  const at = c.at, imagesAt = c.imagesAt;   // ผูกกับคำโฆษณา + ภาพรอบนี้ — ระหว่างรอมีรอบใหม่ ไม่เขียนทับ
  const input = {
    business: s.business,
    sets: c.sets.map((x) => ({
      kind: x.kind, angle: x.angle, primary: x.primary, headline: x.headline, description: x.description,
      image_9x16: x.image ? { scene: x.image.scene, prompt: x.image.story } : null,
    })),
    previous_rounds: previousRounds(s),
  };
  const same = (x: Stored) => !!x.copy && x.copy.at === at && x.copy.imagesAt === imagesAt;
  try {
    const r = await runWithFile<VideoOut>("--competitors-video-json", input, 300_000);
    await update((x) => {
      if (!same(x) || !x.copy) return;
      if (!r.success) { x.copy.videosError = r.error ?? "Claude คิด prompt คลิปไม่สำเร็จ"; return; }
      const vids = r.videos ?? [];
      x.copy.sets = x.copy.sets.map((set, i) => ({ ...set, video: vids[i] ?? null }));
      x.copy.videosAt = now(); x.copy.videosModel = r.model ?? ""; x.copy.videosError = null;
    });
  } catch (e) {
    await update((x) => { if (same(x) && x.copy) x.copy.videosError = (e as Error).message; });
  }
}

/* ---------------- ช่องวางเอง ---------------- */

export async function pasteAds(pageId: string, text: string): Promise<{ ok: true; state: CompetitorsState } | { ok: false; error: string }> {
  if (!/^\d{5,20}$/.test(pageId)) return { ok: false, error: "page_id ไม่ถูกต้อง" };
  if (text.length < 20) return { ok: false, error: "ข้อความสั้นเกินไป — คัดลอกทั้งหน้า (Ctrl+A) จาก Ad Library" };
  if (text.length > 400_000) return { ok: false, error: "ข้อความยาวเกินไป (เกิน 400,000 ตัวอักษร)" };
  if (gc.__adsCompetitorsRun?.kind === "scan") return { ok: false, error: busyText() };
  const cfg = await load();
  const c = cfg.competitors.find((x) => x.pageId === pageId);
  if (!c) return { ok: false, error: "ไม่พบคู่แข่งเจ้านี้ในรายชื่อ" };
  const r = parsePasted(text, c.name);
  if (!r.ok && !r.none) return { ok: false, error: r.error };
  const s = await update((s) => {
    const prev = s.scans[pageId];
    const ads = r.ok ? r.ads : [];
    s.scans[pageId] = {
      pageId, name: c.name, status: ads.length ? "ok" : "none", source: "paste", at: now(),
      total: r.ok ? r.total : 0, ads, error: null, ...diff(prev, ads),
    };
  });
  return { ok: true, state: view(s) };
}

/* ---------------- เพิ่มคู่แข่ง: ชื่อเพจ / page_id / ลิงก์ ---------------- */

export async function resolvePage(query: string): Promise<{ ok: true; pages: PageCandidate[] } | { ok: false; error: string }> {
  const q = query.trim();
  if (q.length < 2 || q.length > 200) return { ok: false, error: "พิมพ์ชื่อเพจ, page_id หรือลิงก์ Ad Library" };
  if (gc.__adsCompetitorsRun?.kind === "scan") return { ok: false, error: busyText() };
  const id = q.match(/view_all_page_id=(\d{5,20})/)?.[1] ?? q.match(/^\d{5,20}$/)?.[0] ?? q.match(/facebook\.com\/(?:profile\.php\?id=)?(\d{5,20})/)?.[1];
  let browser;
  try {
    browser = await openBrowser();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  try {
    if (id) {
      const r = await pageAds(browser, id);
      if (!r.ok) return r;
      // เพจที่ไม่มีแอดรันอยู่ Ad Library ไม่บอกชื่อ → ให้ผู้ใช้ตั้งชื่อเอง (ใช้ page_id เป็นชื่อชั่วคราว)
      return { ok: true, pages: [{ pageId: id, name: r.ads[0]?.pageName ?? `เพจ ${id}`, ads: r.total ?? r.ads.length }] };
    }
    const r = await findPages(browser, q);
    if (!r.ok) return r;
    if (!r.pages.length) return { ok: false, error: `ไม่เจอเพจที่มีแอดรันอยู่จากคำว่า "${q}" — ลองใส่ page_id หรือลิงก์หน้า Ad Library ของเพจนั้นแทน` };
    return r;
  } finally {
    await browser.close().catch(() => {});
  }
}
