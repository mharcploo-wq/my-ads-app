/** แท็บ "เก็บรายชื่อ IG" — รูปข้อมูลที่ใช้ร่วมกันระหว่างหน้าเว็บกับเซิร์ฟเวอร์ */

/** เพดานต่อวัน — ผู้ใช้ตั้งเพดานสูงสุดได้ 500–3,000 · เริ่มที่ 1,500 แล้วขยับขึ้นเองทีละ 250/วันถ้า IG ไม่เตือน */
export const IG_CAP_MIN = 500;
export const IG_CAP_MAX = 3000;
export const IG_CAP_START = 1500;
export const IG_CAP_STEP = 250;

export interface IgSafetySettings {
  maxCap: number;       // เพดานสูงสุดที่ยอมให้
  ramp: boolean;        // ค่อย ๆ ขยับเพดานขึ้นเอง
  breaks: boolean;      // พักยาว 3–8 นาที ทุก ๆ 150–250 คน
  hours: boolean;       // ทำเฉพาะ 09:00–23:00
  humanScroll: boolean; // จังหวะเลื่อนสุ่มเหมือนคนดู
}

/** ที่เก็บในไฟล์ data/ig.json */
export interface IgSafetyState {
  settings: IgSafetySettings;
  capToday: number;          // เพดานของวันนี้ (ตอนเปิดขยับเพดานเอง)
  capDay: string | null;     // วันที่ (เวลาไทย) ที่คำนวณ capToday ล่าสุด
  warnings: string[];        // เวลาที่ IG เตือนแต่ละครั้ง (ISO)
  cooldownUntil: string | null; // ล็อกพักหลังโดนเตือนถึงเวลานี้
  rest: { kind: "break" | "hours"; until: string } | null; // กำลังพักอยู่
  sinceBreak: number;        // เก็บไปกี่คนแล้วนับจากพักยาวครั้งก่อน
  nextBreakAt: number;       // ครบกี่คนแล้วพักยาว (สุ่ม 150–250)
  halvedNote: string | null; // ข้อความตอนลดเพดานครึ่งหนึ่ง (โชว์ 7 วัน)
}

/** สิ่งที่หน้าเว็บได้เห็น */
export interface IgSafetyView {
  settings: IgSafetySettings;
  warnings7d: number;
  cooldownUntil: string | null;
  rest: IgSafetyState["rest"];
  toNextBreak: number | null;
  rampNote: string;
  halvedNote: string | null;
}

/** ร้าน/บัญชีที่ค้นเจอจากคำค้น */
export interface IgAccount {
  id: string;            // pk ของ IG
  username: string;
  fullName: string;
  isPrivate: boolean;
  isVerified: boolean;
  followers: number | null; // null = ยังอ่านไม่ได้
}

/** 1 แถว = 1 คน (สะสมข้ามคำค้น ไม่ซ้ำตาม username) */
export interface IgPerson {
  username: string;
  fullName: string;
  isPrivate: boolean;
  isVerified: boolean;
  sources: string[];     // username ของร้านที่คนนี้ติดตาม
  keywords: string[];    // คำค้นที่ทำให้เจอคนนี้
  firstSeen: string;     // ISO
}

export type JobStatus = "running" | "paused" | "cap" | "blocked" | "cooldown" | "done" | "cancelled";

export interface JobSource {
  id: string;
  username: string;
  followers: number | null;
  got: number;            // เก็บจากร้านนี้แล้วกี่คน
  cursor: string | null;  // ตำแหน่งหน้าถัดไปของรายชื่อ (ทำต่อได้)
  finished: boolean;
  note?: string;          // เช่น "IG ไม่ส่งรายชื่อเพิ่มแล้ว"
}

export interface IgJob {
  id: string;
  keyword: string;
  sources: JobSource[];
  status: JobStatus;
  message?: string;
  startedAt: string;
  updatedAt: string;
  newPeople: number;      // คนใหม่ที่ไม่เคยมีในรายชื่อ
}

export interface IgStatus {
  window: boolean;        // หน้าต่าง Chrome ของ IG เปิดอยู่ไหม
  loggedIn: boolean;
  username: string | null;
  today: number;
  cap: number;
  job: IgJob | null;
  people: number;
  safety: IgSafetyView;
}

export const profileUrl = (username: string) => `https://www.instagram.com/${username}/`;
