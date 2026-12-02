/**
 * 鸣潮（Wuthering Waves）活动抓取。
 *
 * 数据源是官网静态 CDN 上的 JSON（无需登录、无防盗链）：
 *   - 公告菜单：`ArticleMenu.json`，数组，字段 articleId / articleTitle / articleType /
 *     createTime / startTime；注意菜单里**没有** articleTypeName，只有数字 articleType
 *     （实测：51 = 新闻，52 = 公告，53 = 活动）。
 *   - 文章正文：`article/<articleId>.json`，其中 articleContent 是完整 HTML，
 *     articleTypeName 才是中文分类（「公告」「新闻」「活动」）。
 *
 * 活动时间集中在「X.Y版本内容说明」「活动预告」这类正文里，实际写法：
 *   ✦活动时间：2026年11月19日04:00 ~ 2026年12月3日03:59（服务器时间）
 *   ✦活动时间：3.8版本更新后 ~ 2026年12月21日11:59（服务器时间）
 *   ✦活动时间✦ 换行 2024年7月25日10:00 ~ 2024年8月8日03:59（server time)
 *   ✦ 活动时间 ✦ 换行 即日起至8月19日23:59
 * 「版本更新后」用同篇文章里的「更新维护时间」结束时刻（维护完成 ≈ 开服）换算。
 */
import type { Activity, ActivityKind } from '../../shared/types.ts';
import { parseDateRange, toIso } from '../lib/dates.ts';
import { fetchJson } from '../lib/http.ts';
import { stripHtml } from '../lib/text.ts';
import type { SourceAdapter } from './types.ts';

const CDN_BASE = 'https://media-cdn-mingchao.kurogame.com/akiwebsite/website2.0/json/G152/zh';
const MENU_URL = `${CDN_BASE}/ArticleMenu.json`;
const articleJsonUrl = (id: number): string => `${CDN_BASE}/article/${id}.json`;
/** 官网文章页（实测 200，SPA 渲染）：https://mc.kurogames.com/main/news/detail/<id> */
const articlePageUrl = (id: number): string => `https://mc.kurogames.com/main/news/detail/${id}`;

/** 单次运行最多拉几篇正文，控制请求量 */
const MAX_ARTICLES = 8;
/** 菜单里只挑最近这么多天的文章 */
const MAX_AGE_DAYS = 120;
/** 已经结束超过这么多天的活动丢掉（前端还会按窗口再过滤一次） */
const KEEP_PAST_DAYS = 30;

/** 菜单/正文里带活动时间的文章标题特征 */
const CANDIDATE_TITLE =
  /版本内容说明|版本更新维护预告|活动预告|全平台活动|近期活动汇总|活动开启|限时[^，。；]{0,12}活动|主题活动/;

const DAY_MS = 86_400_000;

interface MenuArticle {
  articleId?: number | string;
  articleTitle?: string;
  /** 51 = 新闻，52 = 公告，53 = 活动 */
  articleType?: number;
  createTime?: string;
  startTime?: string;
}

interface ArticleJson {
  articleId?: number;
  articleTitle?: string;
  articleType?: number;
  articleTypeName?: string;
  articleContent?: string;
  startTime?: string;
}

interface RangeHint {
  /** 版本维护开始（版本更新后 ≈ 维护结束，见 versionEnd） */
  versionStart: string | null;
  /** 版本维护结束，用作「X.Y版本更新后」的起点 */
  versionEnd: string | null;
  /** 文章发布时刻，给「即日起」和只写结束时间的条目兜底 */
  publishIso: string | null;
}

/** 把 `2026-11-11 17:47:44` 之类的发布时间转成 ISO+08:00 */
function parseStamp(raw?: string): string | null {
  if (!raw) return null;
  const m = raw.match(/(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/);
  if (!m) return null;
  return toIso({ y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), hh: Number(m[4]), mm: Number(m[5]) });
}

/** ISO → `2026年11月12日11:00`，用于把「版本更新后」替换成具体时刻 */
function isoToCn(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return iso;
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日${m[4]}:${m[5]}`;
}

function classify(name: string): ActivityKind {
  if (/角色活动唤取|武器活动唤取|唤取|共鸣/.test(name)) return 'banner';
  if (/版本更新/.test(name)) return 'version';
  return 'event';
}

/** 活动类型后缀，避免把「限时委托活动活动期间」整段吃进名字 */
const ACTIVITY_SUFFIX =
  /^(?:联动主题活动|限时探索委托活动|限时委托活动|限时战斗活动|限时勘察活动|限时签到活动|限时挑战活动|区域探索活动|七日签到活动|摄影征集活动|预热主题活动|周年庆典活动|特别签到活动|签到活动|战斗活动|休闲活动|网页活动|主题活动|解谜活动|收集活动|挑战活动|活动)/;

/**
 * 从活动时间标记前的正文里找活动名。
 * 同时收集 `[活动名]活动类型` 和独立成行的「活动名」，取离标记最近的那个。
 */
function findName(prefix: string, fallback: string): string {
  let best: { index: number; name: string } | null = null;

  for (const m of prefix.matchAll(/\[([^[\]\n]{1,30})\]([^\s【✦\[\]，。]{0,12})/g)) {
    const inner = m[1].trim();
    if (!inner || /版本|公告|活动时间/.test(inner)) continue;
    const suffix = ACTIVITY_SUFFIX.exec(m[2] ?? '')?.[0] ?? '';
    best = { index: m.index ?? 0, name: suffix ? `${inner} ${suffix}` : inner };
  }

  // 独立标题行：「深坠异想奇境・寻梦者」这类没有方括号的写法
  let pos = 0;
  for (const line of prefix.split('\n')) {
    const trimmed = line.trim();
    const q = trimmed.match(/^[「【]([^」】]{2,30})[」】]\s*([^\s。，]{0,10})$/);
    if (q) {
      const suffix = ACTIVITY_SUFFIX.exec(q[2] ?? '')?.[0] ?? '';
      const name = suffix ? `${q[1]} ${suffix}` : q[1];
      const index = pos + line.indexOf(trimmed);
      if (!best || index > best.index) best = { index, name };
    }
    pos += line.length + 1;
  }

  return best ? best.name : fallback;
}

/**
 * 解析一段「活动时间」后面的值。
 * 处理「X.Y版本更新后」（换成维护结束时刻）和「即日起」（起点用文章发布时间）。
 */
function readRange(tail: string, hint: RangeHint, baseYear: number): { start: string; end: string | null } | null {
  let s = tail.trim();
  if (!s) return null;

  // 即日起至8月19日23:59 / 现已开启，8月19日结束
  if (/^(即日起|今日起|现已开启)/.test(s)) {
    const rest = s.replace(/^(即日起|今日起|现已开启)[至到~～—–\-，,]*/, '').trim();
    const r = parseDateRange(rest, baseYear);
    const endIso = r.end ?? r.start;
    if (!hint.publishIso || !endIso) return null;
    return { start: hint.publishIso, end: endIso };
  }

  // 3.8版本更新后 ~ 2026年12月21日11:59
  if (/(?:\d+(?:\.\d+)?\s*版本)?更新后/.test(s)) {
    if (!hint.versionEnd) return null;
    s = s.replace(/(?:\d+(?:\.\d+)?\s*版本)?更新后/g, isoToCn(hint.versionEnd));
  }

  const r = parseDateRange(s, baseYear);
  if (!r.start) return null;
  return { start: r.start, end: r.end };
}

/** 解析一篇文章，产出若干 Activity */
function parseArticle(menu: MenuArticle, art: ArticleJson, now: number): Activity[] {
  const html = art.articleContent ?? '';
  if (!html) return [];

  const text = stripHtml(html);
  const title = (art.articleTitle ?? menu.articleTitle ?? '').trim();
  const articleId = Number(art.articleId ?? menu.articleId);
  const baseYear = Number((menu.createTime ?? '').slice(0, 4)) || new Date(now).getFullYear();
  const publishIso = parseStamp(menu.startTime ?? menu.createTime) ?? parseStamp(art.startTime);

  // 同篇文章里的「更新维护时间」既是版本条目本身，也是「版本更新后」的换算依据
  const maintM = /更新维护时间[：:]?\s*([^\n✦【]{6,90})/.exec(text);
  const maint = maintM ? parseDateRange(maintM[1], baseYear) : null;
  const hint: RangeHint = {
    versionStart: maint?.start ?? null,
    versionEnd: maint?.end ?? maint?.start ?? null,
    publishIso,
  };

  const out: Activity[] = [];
  const push = (name: string, start: string, end: string | null, seq: number): void => {
    out.push({
      id: `wuwa:${articleId}:${seq}`,
      game: 'wuwa',
      name: name.replace(/\s+/g, ' ').trim().slice(0, 80),
      kind: classify(name),
      start,
      end,
      source: articlePageUrl(articleId),
      rawTitle: title,
    });
  };

  // 版本更新维护本身（标题含「版本更新维护」且解析到维护时段）
  if (maint?.start && /版本更新|更新维护/.test(title)) {
    push(title, maint.start, maint.end, 0);
  }

  let seq = out.length;
  for (const m of text.matchAll(/活动时间/g)) {
    const idx = m.index ?? 0;
    const prefix = text.slice(Math.max(0, idx - 260), idx);
    let tail = text.slice(idx + m[0].length, idx + m[0].length + 100);
    tail = tail.replace(/^[\s✦：:]+/, '').split(/[✦【[]/)[0].trim();
    if (!tail) continue;
    const range = readRange(tail, hint, baseYear);
    if (!range) continue;
    push(findName(prefix, title), range.start, range.end, seq++);
  }

  // 只写结束时间的「即将关闭」告知：✦【终焉矩阵】…结束时间：2026年12月22日03:59（UTC+8）
  for (const m of text.matchAll(/结束时间[：:]?\s*([^\n✦【]{4,40})/g)) {
    const idx = m.index ?? 0;
    const prefix = text.slice(Math.max(0, idx - 80), idx);
    const r = parseDateRange(m[1], baseYear);
    const endIso = r.end ?? r.start;
    if (!endIso || !publishIso || Date.parse(endIso) < now) continue;
    // 取同一条 bullet 里「结束时间」前面的名字，如 ✦【终焉矩阵】第二周期「险境强袭」
    const cut = prefix.lastIndexOf('✦');
    const name = (cut >= 0 ? prefix.slice(cut + 1) : prefix.slice(prefix.lastIndexOf('\n') + 1))
      .replace(/\s+/g, ' ')
      .trim();
    if (!name) continue;
    push(name, publishIso, endIso, seq++);
  }

  return out;
}

export const wuwaAdapter: SourceAdapter = {
  game: 'wuwa',
  label: '鸣潮',
  async fetchActivities(): Promise<Activity[]> {
    const menu = await fetchJson<MenuArticle[]>(MENU_URL);
    const list = Array.isArray(menu) ? menu : [];
    const now = Date.now();

    const candidates = list
      .filter((it) => it && Number.isFinite(Number(it.articleId)) && typeof it.articleTitle === 'string')
      .filter((it) => CANDIDATE_TITLE.test(it.articleTitle ?? ''))
      .filter((it) => {
        const stamp = parseStamp(it.createTime) ?? parseStamp(it.startTime);
        // 没有发布时间的保留（宁可多拉一篇，也别漏）
        return !stamp || now - Date.parse(stamp) <= MAX_AGE_DAYS * DAY_MS;
      })
      .sort((a, b) => (parseStamp(b.createTime) ?? '').localeCompare(parseStamp(a.createTime) ?? ''))
      .slice(0, MAX_ARTICLES);

    const articles = await Promise.all(
      candidates.map(async (it) => {
        try {
          return await fetchJson<ArticleJson>(articleJsonUrl(Number(it.articleId)));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[warn] 鸣潮 article ${it.articleId} 拉取失败：${msg}`);
          return null;
        }
      }),
    );

    const seen = new Set<string>();
    const result: Activity[] = [];
    articles.forEach((art, i) => {
      if (!art) return;
      for (const a of parseArticle(candidates[i], art, now)) {
        const startMs = Date.parse(a.start);
        const endMs = a.end ? Date.parse(a.end) : null;
        if (!Number.isFinite(startMs)) continue;
        // 太久以前的清掉，保留「当前 / 即将开始 / 刚结束」的
        if (endMs !== null ? endMs < now - KEEP_PAST_DAYS * DAY_MS : startMs < now - MAX_AGE_DAYS * DAY_MS) {
          continue;
        }
        const key = `${a.name}|${a.start}|${a.end ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(a);
      }
    });

    return result;
  },
};
