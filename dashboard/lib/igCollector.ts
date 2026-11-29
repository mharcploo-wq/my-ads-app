import "server-only";
import path from "path";
import type { BrowserContext, Page } from "playwright-core";
import { mergePeople, readIg, thaiDay, updateIg, type IncomingUser } from "./igStore";
import { IG_DAILY_CAP, type IgAccount, type IgJob, type IgStatus } from "./igTypes";

/** เก็บรายชื่อผู้ติดตาม IG ผ่านหน้าต่าง Chrome แยก (โปรไฟล์ของโปรแกรมเอง ไม่ใช่ Chrome ของผู้ใช้)
 *  - ผู้ใช้ login เองในหน้าต่างนั้น โปรแกรมไม่เห็น/ไม่เก็บรหัสผ่าน (Chrome จำการ login ไว้ในโฟลเดอร์ data/ig-profile)
 *  - ดึงข้อมูลแบบเดียวกับที่หน้าเว็บ IG ดึงเอง ทีละหน้า เว้นจังหวะสุ่ม 2–6 วิ และมีเพดานต่อวัน
 *  - IG เตือน/ขอยืนยันตัวตนเมื่อไร หยุดทันที */

const PROFILE_DIR = path.join(process.cwd(), "data", "ig-profile");
const HOME = "https://www.instagram.com/";
const APP_ID = "936619743392459"; // รหัสแอปที่หน้าเว็บ instagram.com ส่งไปทุกคำขอ

type Ctl = "run" | "pause" | "cancel";
const gc = globalThis as unknown as {
  __igCtx?: BrowserContext | null;
  __igOpening?: Promise<BrowserContext>;
  __igUser?: { id: string; username: string } | null;
  __igLoop?: boolean;
  __igCtl?: Ctl;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);

/* ---------------- หน้าต่าง Chrome ---------------- */

async function launch(): Promise<BrowserContext> {
  const { chromium } = await import("playwright-core");
  const opts = { headless: false, viewport: null, args: ["--window-size=1100,860"] };
  let ctx: BrowserContext;
  try {
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, { ...opts, channel: "chrome" });
  } catch (e) {
    if (/ProcessSingleton|already in use|lock/i.test((e as Error).message)) throw new Error("หน้าต่าง IG ของโปรแกรมเปิดค้างอยู่ — ปิดหน้าต่างนั้นแล้วลองใหม่");
    try {
      ctx = await chromium.launchPersistentContext(PROFILE_DIR, { ...opts, channel: "msedge" });
    } catch {
      throw new Error("เปิด Chrome/Edge ในเครื่องไม่ได้ — ต้องติดตั้ง Google Chrome");
    }
  }
  ctx.on("close", () => {
    if (gc.__igCtx === ctx) { gc.__igCtx = null; gc.__igUser = null; }
  });
  return ctx;
}

/** เปิด (หรือใช้หน้าต่างเดิม) แล้วคืนแท็บที่อยู่บน instagram.com */
async function igPage(open: boolean): Promise<Page | null> {
  if (!gc.__igCtx) {
    if (!open) return null;
    gc.__igOpening ??= launch().finally(() => { gc.__igOpening = undefined; });
    gc.__igCtx = await gc.__igOpening;
  }
  const ctx = gc.__igCtx;
  const page = ctx.pages().find((p) => !p.isClosed()) ?? (await ctx.newPage());
  if (!page.url().startsWith(HOME)) await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: 45_000 });
  return page;
}

/** ปุ่ม "เปิดหน้าต่าง login IG" */
export async function openLoginWindow(): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const page = await igPage(true);
    await page?.bringToFront();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/* ---------------- เรียกข้อมูลจากหน้าเว็บ IG ---------------- */

type ApiResult = { kind: "ok"; json: Record<string, unknown> } | { kind: "blocked" | "logout" | "error"; message: string };

async function api(page: Page, url: string): Promise<ApiResult> {
  let r: { status: number; text: string };
  try {
    r = await page.evaluate(async ({ u, appId }) => {
      const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1] ?? "";
      const res = await fetch(u, { credentials: "include", headers: { "x-ig-app-id": appId, "x-csrftoken": csrf, "x-requested-with": "XMLHttpRequest" } });
      return { status: res.status, text: await res.text() };
    }, { u: url, appId: APP_ID });
  } catch (e) {
    const m = (e as Error).message ?? "";
    if (/closed|Target page/i.test(m)) return { kind: "error", message: "หน้าต่าง IG ถูกปิด" };
    return { kind: "error", message: `ติดต่อ IG ไม่ได้: ${m.slice(0, 120)}` };
  }
  const t = r.text;
  if (r.status === 429 || /Please wait a few minutes|feedback_required|rate_limit|spam/i.test(t))
    return { kind: "blocked", message: 'IG ขึ้นข้อความ "โปรดลองใหม่ภายหลัง" — หยุดเก็บเพื่อป้องกันบัญชีโดนล็อก แนะนำให้รออย่างน้อย 24 ชั่วโมงแล้วค่อยกด "ทำต่อ"' };
  if (/checkpoint_required|challenge_required|checkpoint_url/i.test(t))
    return { kind: "blocked", message: "IG ขอให้ยืนยันตัวตน — เปิดหน้าต่าง IG แล้วทำตามที่ IG ขอให้เสร็จก่อน จากนั้นรอสักพักแล้วค่อยทำต่อ" };
  if (r.status === 401 || /login_required/i.test(t)) return { kind: "logout", message: "หลุดจากการ login IG — กด “เปิดหน้าต่าง IG” แล้ว login ใหม่" };
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return /<html/i.test(t) ? { kind: "logout", message: "IG ไม่ส่งข้อมูล (อาจหลุด login) — เปิดหน้าต่าง IG แล้วตรวจดู" } : { kind: "error", message: "IG ตอบกลับในรูปแบบที่อ่านไม่ได้" };
  }
  if (r.status >= 400 || json.status === "fail") return { kind: "error", message: String(json.message ?? `IG ตอบ ${r.status}`).slice(0, 160) };
  return { kind: "ok", json };
}

type Raw = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const toUser = (u: Raw): IncomingUser => ({ username: s(u.username), fullName: s(u.full_name), isPrivate: !!u.is_private, isVerified: !!u.is_verified });

/* ---------------- สถานะ / login ---------------- */

async function whoAmI(): Promise<{ id: string; username: string } | null> {
  const ctx = gc.__igCtx;
  if (!ctx) return null;
  const cookies = await ctx.cookies(HOME).catch(() => []);
  const sid = cookies.find((c) => c.name === "sessionid")?.value;
  const uid = cookies.find((c) => c.name === "ds_user_id")?.value;
  if (!sid || !uid) { gc.__igUser = null; return null; }
  if (gc.__igUser?.id === uid) return gc.__igUser;
  const page = await igPage(false).catch(() => null);
  if (!page) return null;
  const r = await api(page, `${HOME}api/v1/users/${uid}/info/`);
  const name = r.kind === "ok" ? s((r.json.user as Raw | undefined)?.username) : "";
  gc.__igUser = { id: uid, username: name || `ผู้ใช้ ${uid}` };
  return gc.__igUser;
}

export async function igStatus(): Promise<IgStatus> {
  const db = await readIg();
  const me = await whoAmI().catch(() => null);
  return {
    window: !!gc.__igCtx,
    loggedIn: !!me,
    username: me?.username ?? null,
    today: db.daily[thaiDay()] ?? 0,
    cap: IG_DAILY_CAP,
    // โปรแกรมถูกปิดระหว่างเก็บ → งานค้างสถานะ "กำลังเก็บ" แต่ไม่มีอะไรทำงานอยู่จริง
    job: db.job && db.job.status === "running" && !gc.__igLoop ? { ...db.job, status: "paused", message: "งานหยุดค้างไว้ (โปรแกรมถูกปิด) — กด “ทำต่อ” เพื่อเก็บต่อจากเดิม" } : db.job,
    people: Object.keys(db.people).length,
  };
}

/* ---------------- ค้นหาร้าน ---------------- */

export async function searchAccounts(q: string): Promise<{ ok: true; accounts: IgAccount[] } | { ok: false; error: string }> {
  if (gc.__igLoop) return { ok: false, error: "กำลังเก็บรายชื่ออยู่ — หยุดชั่วคราวก่อนแล้วค่อยค้นหาใหม่" };
  const page = await igPage(false).catch(() => null);
  if (!page || !(await whoAmI())) return { ok: false, error: "ยังไม่ได้ login IG — กด “เปิดหน้าต่าง IG” แล้ว login ด้วยบัญชีสำรองก่อน" };

  const qs = encodeURIComponent(q);
  let r = await api(page, `${HOME}api/v1/web/search/topsearch/?context=blended&query=${qs}&include_reel=false`);
  if (r.kind === "error") r = await api(page, `${HOME}web/search/topsearch/?context=blended&query=${qs}&include_reel=false`);
  if (r.kind !== "ok") return { ok: false, error: r.message };

  const users = (Array.isArray(r.json.users) ? (r.json.users as Raw[]) : []).map((x) => (x.user ?? x) as Raw).slice(0, 8);
  const accounts: IgAccount[] = users
    .map((u) => ({ id: s(u.pk_id) || String(u.pk ?? ""), username: s(u.username), fullName: s(u.full_name), isPrivate: !!u.is_private, isVerified: !!u.is_verified, followers: null as number | null }))
    .filter((a) => a.id && a.username);

  // จำนวนผู้ติดตาม: ผลค้นหาไม่มีให้ → อ่านจากหน้าโปรไฟล์ทีละร้าน เว้นจังหวะ
  for (const a of accounts) {
    await sleep(rand(1000, 2500));
    const p = await api(page, `${HOME}api/v1/users/web_profile_info/?username=${encodeURIComponent(a.username)}`);
    if (p.kind === "blocked" || p.kind === "logout") return { ok: false, error: p.message };
    if (p.kind !== "ok") continue;
    const u = ((p.json.data as Raw | undefined)?.user ?? {}) as Raw;
    const n = Number((u.edge_followed_by as Raw | undefined)?.count);
    a.followers = Number.isFinite(n) ? n : null;
  }
  return { ok: true, accounts };
}

/* ---------------- งานเก็บรายชื่อ ---------------- */

export async function startJob(keyword: string, picked: IgAccount[]): Promise<{ ok: true } | { ok: false; error: string }> {
  if (gc.__igLoop) return { ok: false, error: "กำลังเก็บรายชื่ออยู่แล้ว" };
  if (!picked.length) return { ok: false, error: "ยังไม่ได้ติ๊กเลือกร้าน" };
  const now = new Date().toISOString();
  const job: IgJob = {
    id: `job-${Date.now()}`,
    keyword: keyword.trim(),
    sources: picked.map((a) => ({ id: a.id, username: a.username, followers: a.followers, got: 0, cursor: null, finished: false })),
    status: "running",
    startedAt: now,
    updatedAt: now,
    newPeople: 0,
  };
  await updateIg((db) => { db.job = job; });
  return resume();
}

export async function resume(): Promise<{ ok: true } | { ok: false; error: string }> {
  if (gc.__igLoop) { gc.__igCtl = "run"; return { ok: true }; }
  const db = await readIg();
  if (!db.job || db.job.status === "done" || db.job.status === "cancelled") return { ok: false, error: "ไม่มีงานค้างให้ทำต่อ" };
  if (!(await igPage(false).catch(() => null)) || !(await whoAmI())) return { ok: false, error: "ยังไม่ได้ login IG — กด “เปิดหน้าต่าง IG” แล้ว login ก่อน" };
  gc.__igCtl = "run";
  gc.__igLoop = true;
  void loop().finally(() => { gc.__igLoop = false; });
  return { ok: true };
}

export async function control(action: "pause" | "cancel") {
  gc.__igCtl = action;
  if (!gc.__igLoop) {
    await updateIg((db) => {
      if (db.job && db.job.status !== "done") { db.job.status = action === "pause" ? "paused" : "cancelled"; db.job.updatedAt = new Date().toISOString(); }
    });
  }
}

async function setStatus(status: IgJob["status"], message?: string) {
  await updateIg((db) => {
    if (!db.job) return;
    db.job.status = status;
    db.job.message = message;
    db.job.updatedAt = new Date().toISOString();
  });
}

/** รอแบบเช็กปุ่มหยุด/ยกเลิกทุกครึ่งวิ */
async function wait(ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (gc.__igCtl !== "run") return false;
    await sleep(Math.min(500, end - Date.now()));
  }
  return gc.__igCtl === "run";
}

async function loop() {
  await setStatus("running");
  for (;;) {
    if (gc.__igCtl === "pause") return setStatus("paused", "หยุดชั่วคราว — กด “ทำต่อ” เพื่อเก็บต่อจากเดิม");
    if (gc.__igCtl === "cancel") return setStatus("cancelled", "ยกเลิกแล้ว — รายชื่อที่เก็บไปแล้วยังอยู่ครบ");

    const db = await readIg();
    const job = db.job;
    if (!job) return;
    const src = job.sources.find((x) => !x.finished);
    if (!src) return setStatus("done", "เก็บครบทุกร้านที่เลือกแล้ว");
    if ((db.daily[thaiDay()] ?? 0) >= IG_DAILY_CAP)
      return setStatus("cap", `ครบเพดานวันนี้ ${IG_DAILY_CAP.toLocaleString()} คนแล้ว — พรุ่งนี้กด “ทำต่อ” เพื่อเก็บต่อจากเดิม`);

    const page = await igPage(false).catch(() => null);
    if (!page) return setStatus("paused", "หน้าต่าง IG ถูกปิด — กด “เปิดหน้าต่าง IG” แล้วกด “ทำต่อ”");

    const url = `${HOME}api/v1/friendships/${src.id}/followers/?count=12&search_surface=follow_list_page${src.cursor ? `&max_id=${encodeURIComponent(src.cursor)}` : ""}`;
    const r = await api(page, url);
    if (r.kind === "blocked") return setStatus("blocked", r.message);
    if (r.kind === "logout") return setStatus("paused", r.message);
    if (r.kind !== "ok") {
      // ร้านนี้ดึงไม่ได้ (เช่น บัญชีส่วนตัว) → ข้ามไปร้านถัดไป ไม่หยุดทั้งงาน
      if (/ถูกปิด/.test(r.message)) return setStatus("paused", "หน้าต่าง IG ถูกปิด — กด “เปิดหน้าต่าง IG” แล้วกด “ทำต่อ”");
      await updateIg((d) => {
        const x = d.job?.sources.find((y) => y.id === src.id);
        if (x) { x.finished = true; x.note = src.got ? `หยุดกลางทาง: ${r.message}` : `ดึงรายชื่อไม่ได้ (บัญชีส่วนตัวหรือ IG ไม่อนุญาต): ${r.message}`; }
      });
      continue;
    }

    const users = (Array.isArray(r.json.users) ? (r.json.users as Raw[]) : []).map(toUser).filter((u) => u.username);
    const next = typeof r.json.next_max_id === "string" && r.json.next_max_id ? r.json.next_max_id : null;
    await updateIg((d) => {
      const j = d.job;
      const x = j?.sources.find((y) => y.id === src.id);
      if (!j || !x) return;
      j.newPeople += mergePeople(d, users, x.username, j.keyword);
      x.got += users.length;
      x.cursor = next;
      if (!next || !users.length) {
        x.finished = true;
        if (x.followers && x.got < x.followers * 0.9) x.note = `IG แสดงรายชื่อให้แค่ ${x.got.toLocaleString()} จาก ${x.followers.toLocaleString()} คน`;
      }
      j.updatedAt = new Date().toISOString();
    });

    if (!(await wait(rand(2000, 6000)))) continue; // กดหยุด/ยกเลิกระหว่างรอ → วนกลับไปบันทึกสถานะ
  }
}
