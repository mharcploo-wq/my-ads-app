import "server-only";
import { promises as fs } from "fs";
import path from "path";
import type { IgJob, IgPerson, IgSafetyState } from "./igTypes";
import { normalizeSafety } from "./igSafety";

/** ไฟล์เก็บรายชื่อ IG สะสม — data/ig.json (โฟลเดอร์ data ไม่ขึ้น git) */
const DATA_DIR = path.join(process.cwd(), "data");
const FILE = path.join(DATA_DIR, "ig.json");

export interface IgDb {
  version: 1;
  people: Record<string, IgPerson>;
  daily: Record<string, number>; // วันที่ (เวลาไทย) → จำนวนคนที่ดึงมาวันนั้น
  job: IgJob | null;              // งานล่าสุด (ทำต่อได้)
  safety: IgSafetyState;          // เพดาน/การพัก/ประวัติ IG เตือน
}

const empty = (): IgDb => ({ version: 1, people: {}, daily: {}, job: null, safety: normalizeSafety(undefined) });

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

export async function readIg(): Promise<IgDb> {
  try {
    const raw = JSON.parse(await fs.readFile(FILE, "utf8")) as Partial<IgDb>;
    return { ...empty(), ...raw, safety: normalizeSafety(raw.safety) };
  } catch {
    return empty();
  }
}

async function write(db: IgDb) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = FILE + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(db), "utf8");
  await fs.rename(tmp, FILE);
}

/** แก้ไฟล์ทีละคำขอ กันเขียนทับกัน */
export function updateIg<T>(fn: (db: IgDb) => T): Promise<T> {
  return serial(async () => {
    const db = await readIg();
    const out = fn(db);
    await write(db);
    return out;
  });
}

/** วันที่ตามเวลาไทย เช่น 2026-11-29 — ใช้นับเพดานรายวัน */
export const thaiDay = (d = new Date()) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

export interface IncomingUser { username: string; fullName: string; isPrivate: boolean; isVerified: boolean }

/** รวมคนที่ดึงมาเข้ารายชื่อ → คืนจำนวนคนใหม่ */
export function mergePeople(db: IgDb, users: IncomingUser[], source: string, keyword: string): number {
  let fresh = 0;
  const now = new Date().toISOString();
  for (const u of users) {
    const p = db.people[u.username];
    if (!p) {
      db.people[u.username] = { ...u, sources: [source], keywords: keyword ? [keyword] : [], firstSeen: now };
      fresh++;
      continue;
    }
    p.fullName = u.fullName || p.fullName;
    p.isPrivate = u.isPrivate;
    p.isVerified = u.isVerified;
    if (!p.sources.includes(source)) p.sources.push(source);
    if (keyword && !p.keywords.includes(keyword)) p.keywords.push(keyword);
  }
  const day = thaiDay();
  db.daily[day] = (db.daily[day] ?? 0) + users.length;
  return fresh;
}
