/**
 * 时间解析工具。
 *
 * 各游戏官方的日期写法五花八门，统一解析为「Asia/Shanghai」时区的 ISO 8601 字符串
 * （形如 2026-11-30T10:00:00+08:00），前端再按本地时区展示。
 */

const TZ_OFFSET = '+08:00';

/** 补零 */
function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * 解析常见中文日期时间写法，返回 { y, m, d, hh, mm } 或 null。
 * 支持的输入示例：
 *   2026/11/30 10:00
 *   2026/11/30
 *   2026年11月30日 10:00
 *   2026-11-30 10:00
 *   11/30 10:00（无年份，按传入 baseYear 补）
 *   12月1日 10:00
 */
export function parseCnDate(
  raw: string,
  baseYear = new Date().getFullYear(),
): { y: number; m: number; d: number; hh: number; mm: number } | null {
  const s = raw
    .replace(/[\u3000\s]+/g, ' ')
    .replace(/[（(].*?[)）]/g, ' ') // 去掉括号备注，如（服务器时间）
    .trim();
  if (!s) return null;

  // 先尝试完整带年份：2026/11/30 10:00、2026年11月30日 10:00、2026-11-30 10:00
  let m = s.match(
    /(\d{4})\s*[\/年\-]\s*(\d{1,2})\s*[\/月\-]\s*(\d{1,2})\s*[日号]?(?:\s*(\d{1,2})[:：](\d{2}))?/,
  );
  if (m) {
    const [, y, mo, d, hh, mm] = m;
    return {
      y: Number(y),
      m: Number(mo),
      d: Number(d),
      hh: hh !== undefined ? Number(hh) : 0,
      mm: mm !== undefined ? Number(mm) : 0,
    };
  }

  // 无年份：11/30 10:00、12月1日 10:00
  m = s.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日号]?(?:\s*(\d{1,2})[:：](\d{2}))?/);
  if (m) {
    const [, mo, d, hh, mm] = m;
    return {
      y: baseYear,
      m: Number(mo),
      d: Number(d),
      hh: hh !== undefined ? Number(hh) : 0,
      mm: mm !== undefined ? Number(mm) : 0,
    };
  }

  return null;
}

/** 把解析出的日期格式化成带 +08:00 的 ISO */
export function toIso(dt: { y: number; m: number; d: number; hh: number; mm: number }): string {
  return `${dt.y}-${pad(dt.m)}-${pad(dt.d)}T${pad(dt.hh)}:${pad(dt.mm)}:00${TZ_OFFSET}`;
}

/**
 * 从一段文本里提取起止时间。
 * 支持分隔符：~ - — – 至 到 ；也支持「开始时间：… 结束时间：…」分开写。
 * 返回的 start/end 均可能为 null。
 */
export function parseDateRange(raw: string, baseYear = new Date().getFullYear()): {
  start: string | null;
  end: string | null;
  raw: string;
} {
  const s = raw.replace(/[\u3000]/g, ' ').trim();

  // 分开写：开始时间：xxx 结束时间：yyy / 活动开始/活动结束
  const startM = s.match(/(?:开始时间|活动开始|开始)[：:]\s*([^，。；;\n]+)/);
  const endM = s.match(/(?:结束时间|活动结束|结束)[：:]\s*([^，。；;\n]+)/);
  if (startM || endM) {
    const start = startM ? parseCnDate(startM[1], baseYear) : null;
    const end = endM ? parseCnDate(endM[1], baseYear) : null;
    if (start || end) {
      return {
        start: start ? toIso(start) : null,
        end: end ? toIso(end) : null,
        raw: s,
      };
    }
  }

  // 区间写法：用 ~ - — – 至 到 拆分；取第一个像日期的片段和第二个像日期的片段
  const parts = s.split(/\s*(?:~|～|—|–|-|至|到)\s*/).map((p) => p.trim()).filter(Boolean);
  const parsed = parts
    .map((p) => parseCnDate(p, baseYear))
    .filter((x): x is NonNullable<typeof x> => !!x);
  if (parsed.length >= 2) {
    return { start: toIso(parsed[0]), end: toIso(parsed[1]), raw: s };
  }
  if (parsed.length === 1) {
    return { start: toIso(parsed[0]), end: null, raw: s };
  }

  return { start: null, end: null, raw: s };
}
