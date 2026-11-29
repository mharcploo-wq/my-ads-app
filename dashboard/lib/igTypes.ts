/** แท็บ "เก็บรายชื่อ IG" — รูปข้อมูลที่ใช้ร่วมกันระหว่างหน้าเว็บกับเซิร์ฟเวอร์ */

export const IG_DAILY_CAP = 1000;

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

export type JobStatus = "running" | "paused" | "cap" | "blocked" | "done" | "cancelled";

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
}

export const profileUrl = (username: string) => `https://www.instagram.com/${username}/`;
