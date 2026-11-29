import "server-only";
import path from "path";
import type { BrowserContext, Page, Response } from "playwright-core";
import { mergePeople, readIg, thaiDay, updateIg, type IncomingUser } from "./igStore";
import { IG_DAILY_CAP, type IgAccount, type IgJob, type IgStatus } from "./igTypes";

/** เก็บรายชื่อผู้ติดตาม IG ผ่านหน้าต่าง Chrome แยก (โปรไฟล์ของโปรแกรมเอง ไม่ใช่ Chrome ของผู้ใช้)
 *  - ผู้ใช้ login เองในหน้าต่างนั้น โปรแกรมไม่เห็น/ไม่เก็บรหัสผ่าน (Chrome จำการ login ไว้ในโฟลเดอร์ data/ig-profile)
 *  - ทำแบบคนใช้จริง: พิมพ์ในช่องค้นหา → เปิดหน้าร้าน → กด "ผู้ติดตาม" → เลื่อนลงช้า ๆ
 *    แล้วอ่านรายชื่อที่หน้าเว็บ IG โหลดมาเอง (ไม่ยิงคำขอเอง — ทดสอบ 29/11/69: ยิงเองโดน 429/404 ส่วนหน้าเว็บโหลดปกติ)
 *  - เว้นจังหวะสุ่ม 2–6 วิ · เพดานต่อวัน · IG เตือนเมื่อไรหยุดทันที */

const PROFILE_DIR = path.join(process.cwd(), "data", "ig-profile");
const HOME = "https://www.instagram.com/";

type Ctl = "run" | "pause" | "cancel";
const gc = globalThis as unknown as {
  __igCtx?: BrowserContext | null;
  __igOpening?: Promise<BrowserContext>;
  __igUser?: { id: string; username: string | null } | null;
  __igLoop?: boolean;
  __igBusy?: boolean; // กำลังค้นหาอยู่
  __igCtl?: Ctl;
  __igWatched?: WeakSet<Page>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
type Raw = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const toUser = (u: Raw): IncomingUser => ({ username: s(u.username), fullName: s(u.full_name), isPrivate: !!u.is_private, isVerified: !!u.is_verified });

const BLOCKED_RE = /Please wait a few minutes|feedback_required|checkpoint_required|challenge_required|rate_limit/i;
const MSG_BLOCKED = 'IG ขึ้นข้อความ "โปรดลองใหม่ภายหลัง" หรือขอยืนยันตัวตน — หยุดเก็บเพื่อป้องกันบัญชีโดนล็อก ให้เปิดหน้าต่าง IG ดูว่า IG ขออะไร แล้วรออย่างน้อย 24 ชั่วโมงค่อยกด "ทำต่อ"';
const MSG_CLOSED = "หน้าต่าง IG ถูกปิด — กด “เปิดหน้าต่าง IG” แล้วกด “ทำต่อ”";

/* ---------------- หน้าต่าง Chrome ---------------- */

/** จำชื่อบัญชีที่ login จากข้อมูลที่หน้าเว็บโหลดมาเอง (xdt_viewer.user.username) */
function watchViewer(page: Page) {
  page.on("response", (res) => {
    if (!res.url().includes("/graphql")) return;
    res.text().then((t) => {
      const m = t.match(/"xdt_viewer":\{"user":\{"username":"([\w.]+)","id":"(\d+)"/);
      if (m) gc.__igUser = { id: m[2], username: m[1] };
    }, () => {});
  });
}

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
  // หน้าต่างที่เปิดไว้ก่อนโปรแกรมโหลดโค้ดใหม่ยังไม่มีตัวจำชื่อบัญชี → ติดให้ครั้งเดียว
  gc.__igWatched ??= new WeakSet();
  if (!gc.__igWatched.has(page)) { gc.__igWatched.add(page); watchViewer(page); }
  if (!page.url().startsWith(HOME)) await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: 45_000 });
  return page;
}

/** ปุ่ม "เปิดหน้าต่าง IG" */
export async function openLoginWindow(): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const page = await igPage(true);
    await page?.bringToFront();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/* ---------------- สถานะ / login ---------------- */

async function loginId(): Promise<string | null> {
  const ctx = gc.__igCtx;
  if (!ctx) return null;
  const cookies = await ctx.cookies(HOME).catch(() => []);
  const sid = cookies.find((c) => c.name === "sessionid")?.value;
  const uid = cookies.find((c) => c.name === "ds_user_id")?.value;
  return sid && uid ? uid : null;
}

export async function igStatus(): Promise<IgStatus> {
  const db = await readIg();
  const uid = await loginId();
  const name = uid && gc.__igUser?.id === uid ? gc.__igUser.username : null;
  return {
    window: !!gc.__igCtx,
    loggedIn: !!uid,
    username: uid ? name ?? `ผู้ใช้ ${uid}` : null,
    today: db.daily[thaiDay()] ?? 0,
    cap: IG_DAILY_CAP,
    // โปรแกรมถูกปิดระหว่างเก็บ → งานค้างสถานะ "กำลังเก็บ" แต่ไม่มีอะไรทำงานอยู่จริง
    job: db.job && db.job.status === "running" && !gc.__igLoop ? { ...db.job, status: "paused", message: "งานหยุดค้างไว้ (โปรแกรมถูกปิด) — กด “ทำต่อ” เพื่อเก็บต่อจากเดิม" } : db.job,
    people: Object.keys(db.people).length,
  };
}

/* ---------------- อ่านข้อมูลที่หน้าเว็บโหลด ---------------- */

type Got = { url: string; status: number; text: string };

/** ดักข้อมูลที่หน้าเว็บ IG โหลดมาระหว่างทำ fn */
async function capture<T>(page: Page, want: (url: string) => boolean, fn: (got: () => Got[]) => Promise<T>): Promise<T> {
  const got: Got[] = [];
  const on = (res: Response) => {
    const u = res.url();
    if (!want(u)) return;
    res.text().then((text) => { got.push({ url: u, status: res.status(), text }); }, () => {});
  };
  page.on("response", on);
  try {
    return await fn(() => got);
  } finally {
    page.off("response", on);
  }
}

type Profile = { id: string; followers: number | null; isPrivate: boolean; fullName: string };

/** เปิดหน้าโปรไฟล์ → ข้อมูลร้าน (จำนวนผู้ติดตาม, บัญชีส่วนตัว) จากข้อมูลที่หน้าโหลดมา */
async function openProfile(page: Page, username: string): Promise<Profile | "blocked" | null> {
  return capture(page, (u) => u.includes("/graphql"), async (got) => {
    await page.goto(`${HOME}${username}/`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    for (let i = 0; i < 16; i++) {
      await sleep(500);
      for (const r of got()) {
        if (r.status === 429 || BLOCKED_RE.test(r.text)) return "blocked";
        if (!r.text.includes('"follower_count"')) continue;
        try {
          const u = (JSON.parse(r.text.split("\n")[0]) as { data?: { user?: Raw } }).data?.user;
          if (u && s(u.username) === username) {
            const n = Number(u.follower_count);
            return { id: s(u.pk) || s(u.id), followers: Number.isFinite(n) ? n : null, isPrivate: !!u.is_private, fullName: s(u.full_name) };
          }
        } catch { /* ชิ้นอื่น */ }
      }
    }
    return null;
  });
}

/* ---------------- ค้นหาร้าน ---------------- */

export async function searchAccounts(q: string): Promise<{ ok: true; accounts: IgAccount[] } | { ok: false; error: string }> {
  if (gc.__igLoop) return { ok: false, error: "กำลังเก็บรายชื่ออยู่ — หยุดชั่วคราวก่อนแล้วค่อยค้นหาใหม่" };
  if (gc.__igBusy) return { ok: false, error: "กำลังค้นหาอยู่ รอสักครู่" };
  const page = await igPage(false).catch(() => null);
  if (!page || !(await loginId())) return { ok: false, error: "ยังไม่ได้ login IG — กด “เปิดหน้าต่าง IG” แล้ว login ด้วยบัญชีสำรองก่อน" };
  gc.__igBusy = true;
  try {
    // 1) พิมพ์ในช่องค้นหาเหมือนคน → IG ส่งรายชื่อบัญชีมาทีละตัวอักษร เอาชุดสุดท้าย
    const found = await capture(page, (u) => u.includes("/graphql"), async (got) => {
      await page.goto(HOME, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await sleep(rand(2000, 3000));
      // วางเคอร์เซอร์ในช่องค้นหาที่มองเห็นอยู่ (หน้าเว็บ IG วาดช่องใหม่ตลอด ทำให้คลิกด้วยตัวระบุตรง ๆ ค้าง)
      const focusSearch = () => page.evaluate(() => {
        const box = [...document.querySelectorAll("input")].find((i) => {
          const r = i.getBoundingClientRect();
          return r.width > 80 && r.height > 0 && /search|ค้นหา/i.test(`${i.placeholder} ${i.getAttribute("aria-label") ?? ""}`);
        });
        if (!box) return false;
        box.focus();
        box.select();
        return document.activeElement === box;
      }).catch(() => false);
      const openPanel = () => page.locator('svg[aria-label="Search"], svg[aria-label="ค้นหา"]').first().click({ timeout: 10_000 }).catch(() => {});
      await openPanel();
      let ok = false;
      for (let i = 0; i < 10 && !ok; i++) { await sleep(800); ok = await focusSearch(); }
      if (!ok) {
        // ไม่เจอ → ลองที่หน้า Explore อีกรอบ
        await page.goto(`${HOME}explore/`, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await sleep(rand(2000, 3000));
        await openPanel();
        for (let i = 0; i < 10 && !ok; i++) { await sleep(800); ok = await focusSearch(); }
      }
      if (!ok) {
        await page.screenshot({ path: path.join(process.cwd(), "data", "ig-search-fail.png") }).catch(() => {});
        throw new Error("หาช่องค้นหาของ IG ไม่เจอ (หน้าเว็บ IG อาจเปลี่ยน)");
      }
      await sleep(rand(500, 1000));
      await page.keyboard.press("Backspace");
      await page.keyboard.type(q, { delay: Math.round(rand(90, 160)) });
      await sleep(4000);
      let last: Raw[] | null = null;
      for (const r of got()) {
        if (r.status === 429 || BLOCKED_RE.test(r.text)) return "blocked" as const;
        if (!r.text.includes("topsearch_connection")) continue;
        try {
          const c = (JSON.parse(r.text.split("\n")[0]) as { data?: Record<string, { users?: Raw[] }> }).data?.xdt_api__v1__fbsearch__topsearch_connection;
          if (c?.users?.length) last = c.users.map((x) => (x.user ?? x) as Raw);
        } catch { /* ชิ้นอื่น */ }
      }
      await page.keyboard.press("Escape").catch(() => {});
      return last;
    });
    if (found === "blocked") return { ok: false, error: MSG_BLOCKED };
    if (!found) return { ok: false, error: "IG ไม่ส่งผลค้นหามา — ลองใหม่อีกครั้ง หรือเปิดหน้าต่าง IG ดูว่ายัง login อยู่ไหม" };

    const accounts: IgAccount[] = found
      .map((u) => ({ id: s(u.pk_id) || s(u.pk) || s(u.id), username: s(u.username), fullName: s(u.full_name), isPrivate: !!u.is_private, isVerified: !!u.is_verified, followers: null as number | null }))
      .filter((a) => a.id && a.username)
      .slice(0, 6);

    // 2) จำนวนผู้ติดตาม + บัญชีส่วนตัว: เปิดหน้าร้านทีละร้าน เว้นจังหวะ
    for (const a of accounts) {
      await sleep(rand(1500, 3000));
      const p = await openProfile(page, a.username).catch(() => null);
      if (p === "blocked") return { ok: false, error: MSG_BLOCKED };
      if (!p) continue;
      a.followers = p.followers;
      a.isPrivate = p.isPrivate;
      a.fullName = p.fullName || a.fullName;
    }
    return { ok: true, accounts };
  } catch (e) {
    const m = (e as Error).message ?? "";
    return { ok: false, error: /closed|Target page/i.test(m) ? MSG_CLOSED : `ค้นหาไม่สำเร็จ: ${m.slice(0, 140)}` };
  } finally {
    gc.__igBusy = false;
  }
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
  if (gc.__igBusy) return { ok: false, error: "กำลังค้นหาอยู่ รอสักครู่" };
  const db = await readIg();
  if (!db.job || db.job.status === "done" || db.job.status === "cancelled") return { ok: false, error: "ไม่มีงานค้างให้ทำต่อ" };
  if (!(await igPage(false).catch(() => null)) || !(await loginId())) return { ok: false, error: "ยังไม่ได้ login IG — กด “เปิดหน้าต่าง IG” แล้ว login ก่อน" };
  gc.__igCtl = "run";
  gc.__igLoop = true;
  void loop()
    .catch((e) => {
      const m = String((e as Error).message ?? "");
      return setStatus("paused", /closed|Target page/i.test(m) ? MSG_CLOSED : `หยุดเพราะเกิดข้อผิดพลาด: ${m.slice(0, 140)} — กด “ทำต่อ” เพื่อลองใหม่`);
    })
    .finally(() => { gc.__igLoop = false; });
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

function stopReason(): [IgJob["status"], string] | null {
  if (gc.__igCtl === "pause") return ["paused", "หยุดชั่วคราว — กด “ทำต่อ” เพื่อเก็บต่อจากเดิม"];
  if (gc.__igCtl === "cancel") return ["cancelled", "ยกเลิกแล้ว — รายชื่อที่เก็บไปแล้วยังอยู่ครบ"];
  return null;
}

async function loop() {
  await setStatus("running");
  for (;;) {
    const stop = stopReason();
    if (stop) return setStatus(stop[0], stop[1]);
    const db = await readIg();
    const job = db.job;
    if (!job) return;
    const src = job.sources.find((x) => !x.finished);
    if (!src) return setStatus("done", "เก็บครบทุกร้านที่เลือกแล้ว");
    if ((db.daily[thaiDay()] ?? 0) >= IG_DAILY_CAP)
      return setStatus("cap", `ครบเพดานวันนี้ ${IG_DAILY_CAP.toLocaleString()} คนแล้ว — พรุ่งนี้กด “ทำต่อ” เพื่อเก็บต่อจากเดิม`);
    const page = await igPage(false).catch(() => null);
    if (!page) return setStatus("paused", MSG_CLOSED);

    const r = await collectSource(page, src.id, src.username, job.keyword);
    if (r === "stopped" || r === "cap") continue; // วนกลับไปบันทึกสถานะ/เช็กเพดานด้านบน
    if (r === "blocked") return setStatus("blocked", MSG_BLOCKED);
    await updateIg((d) => {
      const x = d.job?.sources.find((y) => y.id === src.id);
      if (!x) return;
      x.finished = true;
      if (r !== "done") x.note = r;
      else if (x.followers && x.got < x.followers * 0.9) x.note = `IG แสดงรายชื่อให้แค่ ${x.got.toLocaleString()} จาก ${x.followers.toLocaleString()} คน`;
    });
    if (!(await wait(rand(3000, 6000)))) continue;
  }
}

/** เปิดหน้าร้าน → กด "ผู้ติดตาม" → เลื่อนรายชื่อลงทีละหน้า อ่านรายชื่อที่ IG โหลดมา
 *  ทำต่อจากเดิม = เลื่อนผ่านหน้าที่เคยเก็บแล้ว (คนที่เคยเก็บจากร้านนี้ไม่นับซ้ำ)
 *  คืน "done" | "stopped" | "blocked" | "cap" | ข้อความเหตุผลที่จบร้านนี้ */
async function collectSource(page: Page, id: string, username: string, keyword: string): Promise<string> {
  const isList = (u: string) => u.includes(`/friendships/${id}/followers/`);
  return capture(page, isList, async (got) => {
    const prof = await openProfile(page, username);
    if (prof === "blocked") return "blocked";
    if (prof?.isPrivate) return "บัญชีส่วนตัว — ดูรายชื่อผู้ติดตามไม่ได้";
    if (prof && prof.followers === 0) return "ร้านนี้ไม่มีผู้ติดตาม";
    await sleep(rand(1500, 3000));
    try {
      await page.getByText(/(followers|ผู้ติดตาม)/).first().click({ timeout: 10_000 });
    } catch {
      return "หาปุ่ม “ผู้ติดตาม” ในหน้าร้านไม่เจอ (หน้าเว็บ IG อาจเปลี่ยน)";
    }

    let used = 0, idle = 0;
    for (;;) {
      // รอให้หน้าถัดไปโหลด (สูงสุด ~12 วิ)
      let fresh: Got[] = [];
      for (let i = 0; i < 24; i++) {
        await sleep(500);
        fresh = got().slice(used);
        if (fresh.length) break;
        if (gc.__igCtl !== "run") return "stopped";
      }
      used += fresh.length;
      if (!fresh.length) {
        if (++idle >= 3) return "IG ไม่ส่งรายชื่อเพิ่มแล้ว";
      } else idle = 0;

      let more = true;
      for (const r of fresh) {
        if (r.status === 429 || BLOCKED_RE.test(r.text)) return "blocked";
        let j: { users?: Raw[]; has_more?: boolean; next_max_id?: string };
        try { j = JSON.parse(r.text); } catch { continue; }
        const users = (j.users ?? []).map(toUser).filter((u) => u.username);
        more = !!j.has_more;
        await updateIg((d) => {
          const job = d.job;
          const x = job?.sources.find((y) => y.id === id);
          if (!job || !x) return;
          // นับเฉพาะคนที่ยังไม่เคยเก็บจากร้านนี้ (ทำต่อจากเดิมจะเลื่อนผ่านหน้าที่เก็บแล้ว)
          const newHere = users.filter((u) => !d.people[u.username]?.sources.includes(x.username));
          job.newPeople += mergePeople(d, newHere, x.username, job.keyword || keyword);
          x.got += newHere.length;
          x.cursor = j.next_max_id ?? null;
          job.updatedAt = new Date().toISOString();
        });
      }
      if (fresh.length && !more) return "done";

      if (stopReason()) return "stopped";
      if (((await readIg()).daily[thaiDay()] ?? 0) >= IG_DAILY_CAP) return "cap";

      // เว้นจังหวะแบบคน แล้วเลื่อนรายชื่อในหน้าต่างผู้ติดตามลง
      if (!(await wait(rand(2000, 6000)))) return "stopped";
      const box = await page.locator('div[role="dialog"]').first().boundingBox().catch(() => null);
      if (!box) return "หน้าต่างรายชื่อผู้ติดตามถูกปิด";
      await page.mouse.move(box.x + box.width / 2 + rand(-40, 40), box.y + box.height * rand(0.55, 0.8));
      await page.mouse.wheel(0, Math.round(rand(1800, 3200)));
    }
  });
}
