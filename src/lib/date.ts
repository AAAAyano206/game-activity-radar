/** 前端日期与展示工具（浏览器本地时区） */

export function toDate(iso: string): Date {
  return new Date(iso);
}

export function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

export function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 12/14 */
export function fmtMD(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 12/14 03:59 */
export function fmtMDHM(d: Date): string {
  return `${fmtMD(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 剩余时长的中文描述 */
export function fmtRemaining(ms: number): string {
  if (ms <= 0) return '已结束';
  const totalMin = Math.floor(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  return `${mins} 分`;
}

/** 两个时间点之间跨越的自然日列表（用于坐标轴刻度） */
export function daysBetween(t0: Date, t1: Date): Date[] {
  const out: Date[] = [];
  const cur = new Date(t0);
  cur.setHours(0, 0, 0, 0);
  while (cur.getTime() <= t1.getTime() + 86400000) {
    out.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/** 判断某个时间是否在活动区间内 */
export function isActive(startIso: string, endIso: string | null, now = Date.now()): boolean {
  const s = new Date(startIso).getTime();
  const e = endIso ? new Date(endIso).getTime() : Infinity;
  return s <= now && now <= e;
}
