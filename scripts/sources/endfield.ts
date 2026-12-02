/**
 * 明日方舟：终末地（鹰角）抓取器。
 *
 * 列表走官方 JSON API：web-news.hypergryph.com/api/bulletin。
 * 详情页仍是 Next.js RSC，正文在 `1c:T<UTF-8 字节长度>,<html>` 里；
 * 部分公告没有内嵌正文（只有 brief），因此所有字段都要允许回退到 brief。
 */
import { load } from 'cheerio';
import type { Activity, ActivityKind } from '../../shared/types.ts';
import type { SourceAdapter } from './types.ts';
import { fetchJson, fetchText } from '../lib/http.ts';
import { toIso } from '../lib/dates.ts';
import { excerpt, stripHtml } from '../lib/text.ts';

const SITE = 'https://endfield.hypergryph.com';
const API = 'https://web-news.hypergryph.com/api/bulletin?lang=zh-cn&code=endfield_web&page=1&pageSize=20&tabs[]=';

interface BulletinItem {
  cid: string;
  tab: string;
  title: string;
  displayTime: number;
  brief?: string;
}

interface BulletinResponse {
  code: number;
  msg?: string;
  data?: { list?: BulletinItem[] };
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

interface VersionInfo extends Range {
  name: string;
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
        // 忽略坏分片。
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

/** 从详情页 RSC 中取正文 HTML（可能不存在）。 */
function extractArticleHtml(html: string): string | null {
  const rsc = decodeRsc(html);
  const refs = Array.from(rsc.matchAll(/"data":"\$([0-9a-f]+)"/g), (m) => m[1]);
  for (let i = refs.length - 1; i >= 0; i -= 1) {
    const row = extractTextRow(rsc, refs[i]);
    if (row && row.includes('<')) return row;
  }
  return null;
}

/** 抓出文本里所有完整的 年/月/日 [时:分]。 */
function allDates(text: string): DateParts[] {
  const re = /(\d{4})\s*[/年-]\s*(\d{1,2})\s*[/月-]\s*(\d{1,2})\s*[日号]?(?:\s*(\d{1,2})[:：](\d{2}))?/g;
  const out: DateParts[] = [];
  for (const match of text.matchAll(re)) {
    out.push({
      y: Number(match[1]),
      m: Number(match[2]),
      d: Number(match[3]),
      hh: match[4] ? Number(match[4]) : 0,
      mm: match[5] ? Number(match[5]) : 0,
    });
  }
  return out;
}

/**
 * 找「标签：值」行；值可以没有冒号，也可以写在下一行（页面里常见
 * 「▼//开放时间」换行后再给时间）。
 */
function lineAfterLabel(text: string, labels: string[]): string | null {
  if (!text) return null;
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = 0; i < lines.length; i += 1) {
    for (const label of labels) {
      const match = new RegExp(`${label}\\s*[：:]?\\s*(.*)$`).exec(lines[i]);
      if (!match) continue;
      const value = match[1].trim();
      if (value) return value;
      const next = lines[i + 1];
      if (next && /\d/.test(next)) return next;
    }
  }
  return null;
}

/**
 * 解析一段开放时间。支持：
 * - 2026/11/25 06:00 - 2026/11/25 12:00
 * - 2026/10/01 12:00 - 版本更新维护前
 * - 「某个版本」版本更新后 - 2026/12/23 11:59
 */
function parseSegment(raw: string, versions: VersionInfo[]): Range | null {
  const text = raw
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  const dates = allDates(text);
  const relative = /版本更新后|版本开启后|版本期间|版本更新维护后/.test(text);
  if (relative) {
    const version = versions.find((item) => text.includes(item.name));
    if (!version) return null;
    return {
      start: version.end ?? version.start,
      end: dates.length > 0 ? toIso(dates[0]) : null,
    };
  }

  if (dates.length === 0) return null;
  return {
    start: toIso(dates[0]),
    end: dates.length > 1 ? toIso(dates[1]) : null,
  };
}

/** 版本公告里的「更新维护时间」是 开始 - 结束 两段完整时间。 */
function parseVersion(text: string): Range | null {
  const value = lineAfterLabel(text, ['更新维护时间', '维护时间']);
  if (!value) return null;
  const dates = allDates(value);
  if (dates.length < 2) return null;
  return { start: toIso(dates[0]), end: toIso(dates[1]) };
}

function versionName(title: string): string {
  const match = /「([^」]+)」/.exec(title);
  return match ? match[1] : title.replace(/版本更新说明.*$/, '').trim();
}

function noticeKind(title: string): ActivityKind | null {
  if (/版本更新说明/.test(title)) return 'version';
  if (/寻访|申领/.test(title)) return 'banner';
  return null;
}

function cleanName(title: string): string {
  return title
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/说明$/, '')
    .replace(/公告$/, '')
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

async function getList(tab: 'events' | 'notices'): Promise<BulletinItem[]> {
  const response = await fetchJson<BulletinResponse>(`${API}${tab}`);
  if (response.code !== 0) throw new Error(`终末地公告 API code=${response.code} tab=${tab}`);
  return response.data?.list ?? [];
}

async function articleText(cid: string): Promise<string> {
  try {
    const article = extractArticleHtml(await fetchText(`${SITE}/news/${cid}`));
    return article ? stripHtml(article) : '';
  } catch {
    return '';
  }
}

async function build(): Promise<Activity[]> {
  const [events, notices] = await Promise.all([getList('events'), getList('notices')]);

  const versionItems = notices.filter((item) => /版本更新说明/.test(item.title));
  const bannerItems = notices.filter((item) => {
    const kind = noticeKind(item.title);
    return kind === 'banner';
  });

  // 先解析版本维护时间，后面处理「版本更新后」类相对起点要用。
  const versionTexts = await mapLimit(versionItems, 4, (item) => articleText(item.cid));
  const versions: VersionInfo[] = versionItems
    .map((item, index) => {
      const range = parseVersion(versionTexts[index] || item.brief || '');
      return range ? { name: versionName(item.title), ...range } : null;
    })
    .filter((item): item is VersionInfo => item !== null)
    .sort((a, b) => b.name.length - a.name.length);

  const [bannerTexts, eventTexts] = await Promise.all([
    mapLimit(bannerItems, 4, (item) => articleText(item.cid)),
    mapLimit(events, 4, (item) => articleText(item.cid)),
  ]);

  const out: Activity[] = [];
  const add = (item: BulletinItem, kind: ActivityKind, range: Range, text: string): void => {
    const name = cleanName(item.title);
    if (!name) return;
    out.push({
      id: `endfield:${item.cid}`,
      game: 'endfield',
      name,
      kind,
      start: range.start,
      end: range.end,
      reward: pickReward(text) ?? pickReward(item.brief ?? ''),
      guide: pickGuide(text),
      source: `${SITE}/news/${item.cid}`,
      rawTitle: item.title,
    });
  };

  versionItems.forEach((item, index) => {
    const range = parseVersion(versionTexts[index] || item.brief || '');
    if (range) add(item, 'version', range, versionTexts[index] || item.brief || '');
  });

  bannerItems.forEach((item, index) => {
    const text = bannerTexts[index] || '';
    const value = lineAfterLabel(text, ['开放时间']) ?? lineAfterLabel(item.brief ?? '', ['开放时间']);
    if (!value) return;
    const range = parseSegment(value, versions);
    if (range) add(item, 'banner', range, text);
  });

  events.forEach((item, index) => {
    const text = eventTexts[index] || '';
    const labels = ['活动时间', '活动关卡开启时间', '关卡开放时间', '活动开放时间', '开放时间'];
    const value = lineAfterLabel(text, labels) ?? lineAfterLabel(item.brief ?? '', labels);
    if (!value) return;
    const range = parseSegment(value, versions);
    if (range) add(item, 'event', range, text);
  });

  return out;
}

export const endfieldAdapter: SourceAdapter = {
  game: 'endfield',
  label: '明日方舟：终末地',
  async fetchActivities(): Promise<Activity[]> {
    return build();
  },
};
