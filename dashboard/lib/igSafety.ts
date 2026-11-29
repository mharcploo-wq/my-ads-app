import {
  IG_CAP_MAX, IG_CAP_MIN, IG_CAP_START, IG_CAP_STEP,
  type IgSafetySettings, type IgSafetyState, type IgSafetyView,
} from "./igTypes";

/** กฎกันบัญชีโดนแบนของการเก็บรายชื่อ IG — ไม่ยุ่งกับ IG โดยตรง ทดสอบแยกได้
 *  ตั้ง IG_FAST=1 ตอนทดสอบ: พักยาวเหลือหลักวินาที, ล็อก 24 ชม. เหลือ 24 นาที, พักทุก 20–40 คน */

const FAST = process.env.IG_FAST === "1";
const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const COOLDOWN_MS = FAST ? 24 * 60_000 : DAY;
export const BREAK_MS: [number, number] = FAST ? [3_000, 8_000] : [3 * 60_000, 8 * 60_000];
const BREAK_EVERY: [number, number] = FAST ? [20, 40] : [150, 250];
export const HOURS: [number, number] = [9, 23]; // เวลาไทย เริ่ม ≤ ชม. < จบ

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const thaiDay = (d: Date) => new Date(d.getTime() + 7 * HOUR).toISOString().slice(0, 10);
const clampCap = (v: number) => Math.min(IG_CAP_MAX, Math.max(IG_CAP_MIN, Math.round(v / 50) * 50));

export function defaultSafety(): IgSafetyState {
  return {
    settings: { maxCap: IG_CAP_MAX, ramp: true, breaks: true, hours: true, humanScroll: true },
    capToday: IG_CAP_START,
    capDay: null,
    warnings: [],
    cooldownUntil: null,
    rest: null,
    sinceBreak: 0,
    nextBreakAt: Math.round(rand(...BREAK_EVERY)),
    halvedNote: null,
  };
}

/** ไฟล์เก่าไม่มีส่วนนี้ / มีไม่ครบ → เติมค่าเริ่มต้น */
export function normalizeSafety(s: Partial<IgSafetyState> | undefined): IgSafetyState {
  const d = defaultSafety();
  return { ...d, ...s, settings: { ...d.settings, ...s?.settings } };
}

export const warningsIn7d = (s: IgSafetyState, now = new Date()) =>
  s.warnings.filter((w) => now.getTime() - Date.parse(w) < 7 * DAY).length;

/** เปลี่ยนวัน → ขยับเพดานขึ้น 250 ถ้าเมื่อวาน (วันล่าสุดที่คำนวณ) ได้เก็บจริงและ 7 วันไม่โดนเตือน */
export function rollDay(s: IgSafetyState, daily: Record<string, number>, now = new Date()): void {
  const today = thaiDay(now);
  if (s.capDay === today) return;
  if (s.capDay && s.settings.ramp && (daily[s.capDay] ?? 0) > 0 && warningsIn7d(s, now) === 0)
    s.capToday += IG_CAP_STEP;
  s.capToday = Math.min(clampCap(s.capToday), s.settings.maxCap);
  s.capDay = today;
  if (s.halvedNote && warningsIn7d(s, now) === 0) s.halvedNote = null;
}

/** เพดานที่ใช้จริงวันนี้ */
export function effectiveCap(s: IgSafetyState, now = new Date()): number {
  if (s.settings.ramp) return Math.min(s.capToday, s.settings.maxCap);
  return warningsIn7d(s, now) >= 2 ? clampCap(s.settings.maxCap / 2) : s.settings.maxCap;
}

/** IG เตือน → ล็อกพัก 24 ชม. · เตือนครั้งที่ 2 ใน 7 วัน → ลดเพดานครึ่งหนึ่ง */
export function addWarning(s: IgSafetyState, now = new Date()): void {
  const before = effectiveCap(s, now);
  s.warnings = [...s.warnings, now.toISOString()].slice(-30);
  s.cooldownUntil = new Date(now.getTime() + COOLDOWN_MS).toISOString();
  s.rest = null;
  if (warningsIn7d(s, now) >= 2) {
    // ขยับเองอยู่ → ลด capToday (แล้วค่อยขยับขึ้นใหม่) · เพดานคงที่ → effectiveCap หารครึ่งให้เองช่วง 7 วัน
    if (s.settings.ramp) s.capToday = clampCap(before / 2);
    s.halvedNote = `IG เตือน ${warningsIn7d(s, now)} ครั้งใน 7 วัน — ลดเพดานจาก ${before.toLocaleString()} เหลือ ${effectiveCap(s, now).toLocaleString()} คน/วันแล้ว จะขยับขึ้นใหม่ +${IG_CAP_STEP}/วันเมื่อไม่โดนเตือน 7 วันติด`;
  }
}

export const inCooldown = (s: IgSafetyState, now = new Date()) => !!s.cooldownUntil && Date.parse(s.cooldownUntil) > now.getTime();

/** อยู่ในช่วงเวลาที่อนุญาตไหม (เวลาไทย) */
export function inHours(now = new Date()): boolean {
  const h = new Date(now.getTime() + 7 * HOUR).getUTCHours();
  return h >= HOURS[0] && h < HOURS[1];
}

/** 09:00 เวลาไทยครั้งถัดไป */
export function nextOpen(now = new Date()): Date {
  const t = new Date(now.getTime() + 7 * HOUR);
  const open = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), HOURS[0]) - 7 * HOUR;
  return new Date(open > now.getTime() ? open : open + DAY);
}

/** นับคนที่เก็บเพิ่ม → ถึงรอบพักยาวไหม (คืนระยะเวลาพักเป็นมิลลิวินาที หรือ 0) */
export function countForBreak(s: IgSafetyState, added: number): number {
  if (!s.settings.breaks || added <= 0) return 0;
  s.sinceBreak += added;
  if (s.sinceBreak < s.nextBreakAt) return 0;
  s.sinceBreak = 0;
  s.nextBreakAt = Math.round(rand(...BREAK_EVERY));
  return Math.round(rand(...BREAK_MS));
}

/** รับค่าตั้งจากหน้าเว็บ (กันค่าแปลก) */
export function applySettings(s: IgSafetyState, input: Partial<IgSafetySettings>): void {
  const x = s.settings;
  if (typeof input.maxCap === "number" && Number.isFinite(input.maxCap)) x.maxCap = Math.round(clampCap(input.maxCap) / IG_CAP_STEP) * IG_CAP_STEP;
  for (const k of ["ramp", "breaks", "hours", "humanScroll"] as const) if (typeof input[k] === "boolean") x[k] = input[k];
  s.capToday = Math.min(s.capToday, x.maxCap);
  if (!x.breaks) s.sinceBreak = 0;
}

export function safetyView(s: IgSafetyState, now = new Date()): IgSafetyView {
  const cap = effectiveCap(s, now);
  const w7 = warningsIn7d(s, now);
  let rampNote: string;
  if (!s.settings.ramp) rampNote = `เพดานคงที่ ${cap.toLocaleString()} คน/วัน`;
  else if (cap >= s.settings.maxCap) rampNote = `ถึงเพดานสูงสุดที่ตั้งไว้แล้ว`;
  else if (w7) rampNote = `หยุดขยับเพดาน — IG เตือนใน 7 วันล่าสุด`;
  else {
    const days = Math.ceil((s.settings.maxCap - cap) / IG_CAP_STEP);
    rampNote = `ขยับขึ้น +${IG_CAP_STEP} หลังวันที่ได้เก็บ · ถึง ${s.settings.maxCap.toLocaleString()} ในอีก ${days} วันที่เก็บ`;
  }
  return {
    settings: s.settings,
    warnings7d: w7,
    cooldownUntil: inCooldown(s, now) ? s.cooldownUntil : null,
    rest: s.rest && Date.parse(s.rest.until) > now.getTime() ? s.rest : null,
    toNextBreak: s.settings.breaks ? Math.max(0, s.nextBreakAt - s.sinceBreak) : null,
    rampNote,
    halvedNote: w7 ? s.halvedNote : null,
  };
}
