/**
 * 明日方舟（鹰角）抓取器。
 *
 * 数据源：https://ak.hypergryph.com/news 的 Next.js RSC 内嵌数据。
 * 列表页与详情页都没有独立 JSON API，内容藏在 `self.__next_f.push([1,"..."])`
 * 的 React Flight 数据里；详情正文以 `1a:T<UTF-8 字节长度>,<html>` 的形式出现，
 * 所以截取文本块时必须按字节而不是按字符计算长度。
 */
import { load } from 'cheerio';
import type { Activity, ActivityKind } from '../../shared/types.ts';
import type { SourceAdapter } from './types.ts';
import { fetchText } from '../lib/http.ts';
import { parseCnDate, toIso } from '../lib/dates.ts';
import { excerpt, stripHtml } from '../lib/text.ts';

const BASE = 'https://ak.hypergryph.com';
const NEWS_URL = `${BASE}/news`;

interface NewsItem {
  cid: string;
  tab?: string;
  title: string;
  displayTime: number;
  brief?: string;
}

interface DateParts {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
}

interface Range {
  start: string;
  end: string | null;
}

/** 把页面里所有 `self.__next_f.push([1,"..."])` 的字符串拼成完整 RSC 文本。 */
function decodeRsc(html: string): string {
  const $ = load(html);
  let rsc = '';
  $('script').each((_, el) => {
    const code = $(el).html() ?? '';
    if (!code.includes('__next_f')) return;
    const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    for (const match of code.matchAll(re)) {
      try {
        const part = JSON.parse(match[1]) as unknown;
        if (typeof part === 'string') rsc += part;
      } catch {
        // 单个分片坏了不影响其他分片。
      }
    }
  });
  return rsc;
}

/** 按 `\n<ref>:T<hexLen>,` 找到文本块，用 UTF-8 字节偏移截取。 */
function extractTextRow(rsc: string, ref: string): string | null {
  const match = new RegExp(`\\n${ref}:T([0-9a-f]+),`).exec(rsc);
  if (!match) return null;
  const charStart = match.index + match[0].length;
  const byteStart = Buffer.byteLength(rsc.slice(0, charStart), 'utf8');
  const byteLen = Number.parseInt(match[1], 16);
  if (!Number.isFinite(byteLen) || byteLen <= 0) return null;
  return Buffer.from(rsc, 'utf8').subarray(byteStart, byteStart + byteLen).toString('utf8');
}

/** 从详情页 RSC 中取 articleData.data 指向的正文 HTML。 */
function extractArticleHtml(html: string): string | null {
  const rsc = decodeRsc(html);
  const refs = Array.from(rsc.matchAll(/"data":"\$([0-9a-f]+)"/g), (m) => m[1]);
  for (let i = refs.length - 1; i >= 0; i -= 1) {
    const row = extractTextRow(rsc, refs[i]);
    if (row && row.includes('<')) return row;
  }
  return null;
}

/** 从 JSON 文本的 start 位置开始，做字符串感知的括号配平，截出一个完整对象。 */
function sliceJsonObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Unix 秒 → 上海（+08:00）墙钟时间字段。 */
function cnParts(ts: number): DateParts {
  const d = new Date((ts + 8 * 3600) * 1000);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    hh: d.getUTCHours(),
    mm: d.getUTCMinutes(),
  };
}

function firstDateLine(text: string): string | null {
  for (const line of text.split('\n')) {
    const match = /(?:活动时间|关卡开放时间|活动开放时间|开放时间|开启时间)[：:]\s*([^\n]+)/.exec(line);
    if (match && /\d/.test(match[1])) return match[1];
  }
  return null;
}

/**
 * 解析「12月02日 12:00 - 12月23日 03:59」这类无年份区间。
 * 年份以公告 displayTime 为基准；跨年时自动 +1。
 */
function parseRange(raw: string, base: DateParts): Range | null {
  const cleaned = raw
    .replace(/[\u3000]/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .trim();
  if (!cleaned) return null;

  const parts = cleaned
    .split(/\s*(?:~|～|—|–|-|至|到)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const first = parts[0];
  const start = parseCnDate(first, base.y);
  if (!start) return null;
  if (!/\d{4}/.test(first) && start.m < base.m - 6) start.y += 1;

  let end: DateParts | null = null;
  if (parts.length >= 2) {
    const second = parts.slice(1).join(' ');
    end = parseCnDate(second, start.y);
    if (end && !/\d{4}/.test(second) && end.m < start.m) end.y = start.y + 1;
  }

  return { start: toIso(start), end: end ? toIso(end) : null };
}

/** 解析「维护时间：2026年12月02日06:00 ~ 12:00」这类版本维护区间。 */
function parseVersionRange(text: string): Range | null {
  const at = text.search(/维护时间|计划将于/);
  if (at < 0) return null;
  const seg = text.slice(at, at + 260).replace(/\n/g, ' ');
  const match =
    /(\d{4}年\d{1,2}月\d{1,2}日)\s*(\d{1,2})[:：](\d{2})\s*(?:~|～|—|–|-|至|到)\s*(?:(\d{4}年\d{1,2}月\d{1,2}日)\s*)?(\d{1,2})[:：](\d{2})/.exec(
      seg,
    );
  if (!match) return null;
  const start = parseCnDate(`${match[1]} ${match[2]}:${match[3]}`);
  const end = parseCnDate(`${match[4] ?? match[1]} ${match[5]}:${match[6]}`);
  if (!start || !end) return null;
  return { start: toIso(start), end: toIso(end) };
}

function kindOf(title: string): ActivityKind {
  if (/卡池|寻访/.test(title)) return 'banner';
  if (/版本/.test(title)) return 'version';
  return 'event';
}

function cleanName(title: string): string {
  return title
    .replace(/^\[(?:活动预告|明日方舟)\]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function pickReward(text: string): string | undefined {
  const match = /(?:主要奖励|活动奖励|奖励内容|奖励)[：:]\s*([^\n]{2,160})/.exec(text);
  if (match) return match[1].trim();
  return excerpt(text, /(?:可获得|获取)[：:\s]/, 0, 120) ?? undefined;
}

function pickGuide(text: string): string | undefined {
  const match = /(?:活动说明|玩法说明|活动内容|参与条件)[：:]\s*([^\n]{2,140})/.exec(text);
  return match ? match[1].trim() : undefined;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function loadNews(): Promise<{ activity: NewsItem[]; announcement: NewsItem[] }> {
  const rsc = decodeRsc(await fetchText(NEWS_URL));
  const key = '"initialData":';
  const at = rsc.indexOf(key);
  if (at < 0) throw new Error('明日方舟新闻页未找到 initialData');
  const raw = sliceJsonObject(rsc, at + key.length);
  if (!raw) throw new Error('明日方舟 initialData 截取失败');
  const data = JSON.parse(raw) as {
    ACTIVITY?: { list?: NewsItem[] };
    ANNOUNCEMENT?: { list?: NewsItem[] };
  };
  return {
    activity: data.ACTIVITY?.list ?? [],
    announcement: data.ANNOUNCEMENT?.list ?? [],
  };
}

async function detailText(cid: string): Promise<string> {
  try {
    const article = extractArticleHtml(await fetchText(`${BASE}/news/${cid}`));
    return article ? stripHtml(article) : '';
  } catch {
    return '';
  }
}

async function build(): Promise<Activity[]> {
  const { activity, announcement } = await loadNews();
  const versionItems = announcement.filter(
    (item) => /版本更新/.test(item.title) && !/预下载|闪断/.test(item.title),
  );

  const candidates = [
    ...activity.map((item) => ({ item, version: false })),
    ...versionItems.map((item) => ({ item, version: true })),
  ];
  const seen = new Set<string>();
  const unique = candidates.filter(({ item }) => {
    if (seen.has(item.cid)) return false;
    seen.add(item.cid);
    return true;
  });

  const texts = await mapLimit(unique, 4, ({ item }) => detailText(item.cid));
  const out: Activity[] = [];

  unique.forEach(({ item, version }, index) => {
    const text = texts[index] || '';
    const base = cnParts(item.displayTime);
    let range: Range | null = version
      ? parseVersionRange(text || item.brief || '')
      : parseRange(firstDateLine(text) ?? firstDateLine(item.brief ?? '') ?? '', base);

    // 创作征集类公告没有「活动时间」，写的是「即日起」+「活动结束时间」。
    if (!range && !version) {
      const endMatch = /活动结束时间[：:]\s*([^\n]+)/.exec(text);
      if (endMatch && /即日起/.test(text)) {
        const end = parseCnDate(endMatch[1], base.y);
        if (end) range = { start: toIso(base), end: toIso(end) };
      }
    }
    if (!range) return;

    const name = cleanName(item.title);
    if (!name) return;

    out.push({
      id: `arknights:${item.cid}`,
      game: 'arknights',
      name,
      kind: version ? 'version' : kindOf(item.title),
      start: range.start,
      end: range.end,
      reward: pickReward(text) ?? pickReward(item.brief ?? ''),
      guide: pickGuide(text),
      source: `${BASE}/news/${item.cid}`,
      rawTitle: item.title,
    });
  });

  return out;
}

export const arknightsAdapter: SourceAdapter = {
  game: 'arknights',
  label: '明日方舟',
  async fetchActivities(): Promise<Activity[]> {
    return build();
  },
};
