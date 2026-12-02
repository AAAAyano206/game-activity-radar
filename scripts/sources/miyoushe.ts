/**
 * 米游社系（原神 / 崩坏：星穹铁道 / 绝区零）通用活动抓取。
 *
 * 数据来源（都是米游社公开接口，无需登录）：
 *   1. 官方推荐帖：/post/wapi/getOfficialRecommendedPosts?gids=<g>&page_size=5
 *      —— 实时性最好，但只有 5 条，且常混入生日 / 同人 / 工具更新等非活动帖。
 *   2. 官方公告版块：/post/wapi/getForumPostList?forum_id=<f>&gids=<g>&size=20
 *      —— 按 last_id 翻页，能补到当前版本的活动 / 卡池 / 版本更新公告。
 *         原神 forum_id=28、崩铁 53、绝区零 58（版块 id 是全局的，gids 只是过滤）。
 *   3. 帖子详情：/post/wapi/getPostFull?post_id=<id>&read=1
 *      —— 正文在 data.post.post.content（HTML），时间写在正文里。
 *         走只读镜像 bbs-api-static.miyoushe.com（内容一致、不限频）。
 *
 * 坑（实测）：
 *   - 主站 bbs-api 的 getPostFull 有访问频率限制，短时间连发会整段返回
 *     {"retcode":1034}（HTTP 仍是 200），要冷几分钟；改用 bbs-api-static 后不再触发。
 *   - 列表接口 sort_type=1 是「推荐/热度」排序，翻页顺序会漂移；sort_type=2 才是按发布
 *     时间倒序，所以列表固定用 sort_type=2。
 *   - 列表接口返回的 content 只有约 100 字摘要，时间经常被截断，不能当正文用。
 *   - 时间写法极多：「2026/11/30 10:00 ~ 2026/12/14 03:59」「2026年12月1日-2026年12月31日23:59」
 *     「2026/11/11 4.7版本更新后 - 2026/12/22 15:00」「3.4版本更新后 ~ 2027/02/24 05:59」。
 *     最后一种没有绝对起点，需要用同一批公告里的「版本更新时间」来换算。
 */

import type { Activity, ActivityKind, GameId } from '../../shared/types.ts';
import { parseCnDate, toIso } from '../lib/dates.ts';
import { extractReward, stripHtml } from '../lib/text.ts';
import { fetchJson } from '../lib/http.ts';

const API_BASE = 'https://bbs-api.miyoushe.com';
/**
 * 详情接口的只读镜像。主站 bbs-api 在短时间内被连续请求后会整段返回
 * {"retcode":1034}（HTTP 仍是 200，冷几分钟才恢复），而 static 站点不限制，
 * 内容与主站一致，所以正文一律走这里。
 */
const API_STATIC = 'https://bbs-api-static.miyoushe.com';
const REFERER = 'https://www.miyoushe.com/';

/**
 * HoYoLAB（海外站）的公告接口。GitHub Actions 的出口访问国内 CDN 经常
 * Connect Timeout，访问 HoYoLAB 却稳定；内容与米游社基本同步（同一条公告
 * 的中文版），所以拿它当兜底。post_id 与米游社不通用，详情必须同源取。
 */
const LAB_API = 'https://bbs-api-os.hoyolab.com/community';
const LAB_HEADERS = { Referer: 'https://www.hoyolab.com/', 'x-rpc-language': 'zh-cn' };

/** 每款游戏对应的米游社版块与文章详情页路径 */
const GAME_CONF: Record<'genshin' | 'hsr' | 'zzz', { forumId: number; path: string }> = {
  genshin: { forumId: 28, path: 'ys' },
  hsr: { forumId: 53, path: 'sr' },
  zzz: { forumId: 58, path: 'zzz' },
};

/**
 * 列表翻页数：每页 20 条。sort_type=2 是按发布时间倒序（稳定），
 * 5 页约覆盖最近 3~4 周的公开发帖，足够兜住当前版本的活动 / 卡池 / 版本公告。
 */
const LIST_PAGES = 5;

/** 详情请求最小间隔（毫秒）。static 站点很宽松，只要串行即可 */
const DETAIL_GAP_MS = 300;

/** 条目过于陈旧就不必进雷达：结束时间早于「今天 - 30 天」的直接丢弃 */
const KEEP_DAYS_AFTER_END = 30;

/** 单款游戏最多拉多少篇详情（static 站点约 0.2s/篇 + 300ms 间隔） */
const MAX_DETAIL_POSTS = 30;

// ---------------------------------------------------------------------------
// 接口返回结构
// ---------------------------------------------------------------------------

interface ApiResp<T> {
  retcode: number;
  message: string;
  data: T | null;
}

/** getForumPostList / getPostFull 里的帖子对象（只声明用到的字段） */
interface RawPost {
  post_id: string | number;
  subject?: string;
  content?: string;
  /** 发布时间（Unix 秒） */
  created_at?: number;
  f_forum_id?: number;
  /** 帖子来自哪个站：米游社（国服）还是 HoYoLAB（海外站，GitHub Actions 里更稳） */
  origin?: 'miyoushe' | 'hoyolab';
}

interface ForumListData {
  list?: Array<{ post?: RawPost }>;
  last_id?: string;
  is_last?: boolean;
}

interface PostFullData {
  post?: { post?: RawPost };
}

/** 时间点：带 +08:00 的 ISO 字符串 */
interface DatePoint {
  iso: string;
  /** 原文里是否写了 4 位年份（用于跨年修正） */
  explicitYear: boolean;
}

/** 从一段带标签的正文里解析出的时间区间候选 */
interface RangeCandidate {
  start: string;
  end: string | null;
  /** 置信分：标签越明确分越高，任务子区间等会被扣分 */
  score: number;
  /** 命中该区间的标签，便于调试 */
  keyword: string;
}

// ---------------------------------------------------------------------------
// 日期解析
// ---------------------------------------------------------------------------

/**
 * 日期片段正则：支持 2026/11/30、2026年11月30日 10:00、2026-11-30、11/30、12月1日。
 * 刻意不接受「.」作分隔符，否则「4.7版本」会被误认成 4 月 7 日。
 */
const DATE_SRC = String.raw`(?:\d{4}\s*[年\/\-]\s*)?\d{1,2}\s*[月\/\-]\s*\d{1,2}\s*[日号]?(?:\s*\d{1,2}\s*[:：]\s*\d{1,2}(?:\s*[:：]\s*\d{1,2})?)?`;

/** 区间分隔符：~ ～ — – 至 到 以及「 - 」/「-」（日期本身的分隔符已先被吃掉） */
const SEP_SRC = String.raw`(?:~|～|—|–|至|到|\s-\s|-)`;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Unix 秒 → 带 +08:00 的 ISO（用于「版本更新后」解析失败时的兜底起点） */
function isoFromUnix(sec: number): string {
  const d = new Date((sec + 8 * 3600) * 1000);
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:00+08:00`
  );
}

/**
 * 把一个日期片段解析成 ISO。
 * - 24:00 归一化到次日 00:00（部分公告会这么写）；
 * - 没写年份且解析结果比现在早 120 天以上时，认为跨到了下一年
 *   （例如 12 月的公告写「1月5日」）。
 */
function parsePoint(raw: string, baseYear: number): DatePoint | null {
  const dt = parseCnDate(raw, baseYear);
  if (!dt) return null;
  if (dt.m < 1 || dt.m > 12 || dt.d < 1 || dt.d > 31) return null;

  let { y, m, d, hh, mm } = dt;
  if (hh >= 24) {
    const rolled = new Date(Date.UTC(y, m - 1, d + Math.floor(hh / 24), hh % 24, mm));
    y = rolled.getUTCFullYear();
    m = rolled.getUTCMonth() + 1;
    d = rolled.getUTCDate();
    hh = rolled.getUTCHours();
  }

  const explicitYear = /\d{4}\s*[年\/\-]/.test(raw);
  if (!explicitYear) {
    const guess = Date.UTC(y, m - 1, d, hh, mm);
    if (guess < Date.now() - 120 * 24 * 3600 * 1000) y += 1;
  }

  return { iso: toIso({ y, m, d, hh, mm }), explicitYear };
}

/**
 * 在「标签 + 其后 180 字」的窗口里找时间：
 *   1) 「3.4版本更新后 ~ 2027/02/24 05:59」——相对版本更新时刻；
 *   2) 「起 ~ 止」标准区间；
 *   3) 只有一个时间点（常驻 / 版本更新时间）。
 */
function extractRange(
  window: string,
  versionTimes: Map<string, string>,
  baseYear: number,
  fallbackStart: string | null,
): { start: string; end: string | null } | null {
  // 1) 相对起点：X.Y版本更新后 + 绝对终点
  let m = window.match(new RegExp(String.raw`(\d+\.\d+)\s*版本更新后\s*${SEP_SRC}\s*(${DATE_SRC})`));
  if (m) {
    const end = parsePoint(m[2], baseYear);
    const start = versionTimes.get(m[1]) ?? fallbackStart;
    if (start && end) return { start, end: end.iso };
  }

  // 2) 标准区间：起点 [中间可能夹着「版本更新后」等说明] 分隔符 终点
  m = window.match(new RegExp(String.raw`(${DATE_SRC})([^\n]{0,32}?)${SEP_SRC}\s*(${DATE_SRC})`));
  if (m) {
    const start = parsePoint(m[1], baseYear);
    const end = parsePoint(m[3], baseYear);
    if (start && end) {
      let startIso = start.iso;
      // 起点后面若跟着「4.7版本更新后」，用该版本的真实更新时间替换 00:00
      const rel = m[2]?.match(/(\d+\.\d+)\s*版本更新后/);
      if (rel && versionTimes.has(rel[1])) startIso = versionTimes.get(rel[1])!;

      let endIso = end.iso;
      if (!end.explicitYear && endIso < startIso) {
        // 终点没写年份却早于起点，说明跨年（如 12/20 ~ 1/5）：年份 +1
        const nextYear = Number(endIso.slice(0, 4)) + 1;
        endIso = `${nextYear}${endIso.slice(4)}`;
      }
      if (endIso < startIso) return { start: endIso, end: startIso };
      return { start: startIso, end: endIso };
    }
  }

  // 3) 相对起点 + 永久开放
  m = window.match(/(\d+\.\d+)\s*版本更新后\s*(?:永久开放|开启|开放)/);
  if (m) {
    const start = versionTimes.get(m[1]) ?? fallbackStart;
    if (start) return { start, end: null };
  }

  // 4) 单个时间点（版本更新时间 / 常驻开启时间等）
  m = window.match(new RegExp(DATE_SRC));
  if (m) {
    const start = parsePoint(m[0], baseYear);
    if (start) return { start: start.iso, end: null };
  }

  return null;
}

// ---------------------------------------------------------------------------
// 正文里找时间区间
// ---------------------------------------------------------------------------

/** 时间标签 → 置信分；分数越高越像「活动主区间」 */
const ANCHORS: Array<{ re: RegExp; score: number }> = [
  { re: /整体活动时间/g, score: 7 },
  { re: /版本持续时间|持续时间为|持续时间/g, score: 6 },
  { re: /活动时间|活动日期/g, score: 5 },
  { re: /跃迁时间|祈愿时间|频段时间|卡池时间/g, score: 5 },
  { re: /版本更新时间|更新时间|维护时间/g, score: 4 },
  { re: /活动开启|活动结束|开启时间|结束时间/g, score: 4 },
  { re: /开放时间/g, score: 3 },
  { re: /活动期间/g, score: 3 },
  { re: /预下载时间/g, score: 2 },
  { re: /任务完成时间|爆发期|领取时间|兑换时间|截止时间|报名时间/g, score: -6 },
];

/** 只有这些「主区间」标签才需要看前文：前文出现下列词说明是子时间 */
const PENALTY_ANCHOR = /活动时间|活动期间|开放时间|活动开启|活动结束/;
const PENALTY_BEFORE = /任务|爆发|领取|兑换|截止|名单|购买|上架|有效期|公示|发奖/;

function collectCandidates(
  text: string,
  versionTimes: Map<string, string>,
  baseYear: number,
  fallbackStart: string | null,
  isVersionPost: boolean,
): RangeCandidate[] {
  const out: RangeCandidate[] = [];

  // 特殊规则：版本公告常写成「更新开始时间：X」+「版本结束时间为 Y」，
  // 两个时间点分处正文两端，普通「标签 + 窗口」抓不到，单独处理。
  // 只对标题像版本公告的帖子生效，避免活动帖里的「更新时间」被误当成版本区间。
  const upd = isVersionPost ? text.match(
    new RegExp(String.raw`(?:更新开始时间|更新时间|维护开始时间|开服时间)[^\d]{0,10}(${DATE_SRC})`),
  ) : null;
  if (upd) {
    const start = parsePoint(upd[1], baseYear);
    const verEnd = text.match(
      new RegExp(String.raw`版本结束时间[^\d]{0,6}(${DATE_SRC})`),
    );
    const end = verEnd ? parsePoint(verEnd[1], baseYear) : null;
    if (start) {
      out.push({
        start: start.iso,
        end: end?.iso ?? null,
        // 只有拿到版本结束时间才算完整区间，否则不如「持续时间」可信
        score: end ? 7 : 5,
        keyword: '更新开始+版本结束',
      });
    }
  }

  for (const anchor of ANCHORS) {
    // 每次新建正则，避免共享 lastIndex
    const re = new RegExp(anchor.re.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      // 标签前 24 字 + 标签后 180 字。正文里的换行先压成空格，
      // 因为「活动时间」和具体日期常分在两行。
      const before = text.slice(Math.max(0, m.index - 24), m.index);
      const window = text.slice(m.index, m.index + 180).replace(/\s+/g, ' ');
      let score = anchor.score;
      // 「任务完成时间」「紊乱爆发期」这类子区间降权，但不能误伤
      // 「4.7版本的持续时间为…」前面的「补偿说明」等上下文
      if (PENALTY_ANCHOR.test(anchor.re.source) && PENALTY_BEFORE.test(before)) score -= 6;

      const range = extractRange(window, versionTimes, baseYear, fallbackStart);
      if (!range) continue;
      // 「活动结束时间：X」这种只写了终点的标签不能当成活动起点
      if (!range.end && /活动结束|结束时间/.test(anchor.re.source)) continue;
      out.push({ ...range, score, keyword: anchor.re.source });
    }
  }

  // 同一个时间区间可能被多个标签命中（如「整体活动时间」也含「活动时间」），保留最高分
  const best = new Map<string, RangeCandidate>();
  for (const c of out) {
    const key = `${c.start}|${c.end}`;
    const prev = best.get(key);
    if (!prev || c.score > prev.score) best.set(key, c);
  }

  // 兜底：全文一个标签都没命中，但正文确实写了区间（少数网页活动帖）
  if (best.size === 0) {
    const head = text.slice(0, 800).replace(/\s+/g, ' ');
    const m = head.match(new RegExp(String.raw`(${DATE_SRC})[^\n]{0,32}?${SEP_SRC}\s*(${DATE_SRC})`));
    if (m) {
      const start = parsePoint(m[1], baseYear);
      const end = parsePoint(m[2], baseYear);
      if (start && end) {
        best.set(`${start.iso}|${end.iso}`, { start: start.iso, end: end.iso, score: 1, keyword: 'fallback' });
      }
    }
  }

  return [...best.values()];
}

/** 按活动类型挑出最终要输出的区间 */
function pickRanges(cands: RangeCandidate[], kind: ActivityKind): RangeCandidate[] {
  const threshold = kind === 'event' ? 4 : kind === 'version' ? 3 : 3;
  const cap = kind === 'banner' ? 6 : kind === 'version' ? 1 : 4;

  const usable = cands
    .filter((c) => c.score >= threshold)
    .sort((a, b) => b.score - a.score || a.start.localeCompare(b.start));

  const picked: RangeCandidate[] = [];
  for (const c of usable) {
    if (picked.length >= cap) break;
    picked.push(c);
  }
  return picked.sort((a, b) => a.start.localeCompare(b.start));
}

// ---------------------------------------------------------------------------
// 版本更新时间映射（用于「X.Y版本更新后」这种相对起点）
// ---------------------------------------------------------------------------

function collectVersionTimes(posts: RawPost[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of posts) {
    const subject = p.subject ?? '';
    const ver = subject.match(/(\d+\.\d+)\s*版本/)?.[1];
    if (!ver || map.has(ver)) continue;

    const text = stripHtml(p.content ?? '');
    if (!text) continue;

    // 「【版本更新时间】2026/12/02 06:00」「■更新时间 2026/11/11 06:00开始」
    let m = text.match(
      new RegExp(String.raw`(?:版本)?更新(?:时间|日期)[^\d]{0,8}(${DATE_SRC})`),
    );
    // 「4.7版本的持续时间为 2026/11/11 4.7版本更新后 - ...」取区间起点
    if (!m) {
      const escaped = ver.replace('.', '\\.');
      m = text.match(
        new RegExp(String.raw`${escaped}\s*版本的持续时间为\s*(${DATE_SRC})`),
      );
    }
    if (!m) continue;

    const point = parsePoint(m[1], new Date().getFullYear());
    if (point) map.set(ver, point.iso);
  }
  return map;
}

// ---------------------------------------------------------------------------
// 帖子列表 / 详情
// ---------------------------------------------------------------------------

/** 官方推荐帖里只要求不是明显噪音；版块列表则要求标题带活动/卡池/版本字样 */
const TITLE_GOOD = /活动|祈愿|跃迁|版本|更新|开启|上线|挑战|说明|速递|一览|频段|登录即领/;
const TITLE_BAD =
  /生日|同人|绘画|征集|抽奖|获奖|名单|作品展示|周边|壁纸|月历|反馈|问卷|调研|攻略|工具|优惠券|礼包|兑换|客服|表情包|展览馆|角色PV|动画短片|直播|签到|投票|访谈|电台|播客|内容专题页|专题展示|商城|上新|时装|丽都城募|卓越搭档|招领|退款|优惠|测试|招募|特别节目|节目预告|直播间|兑换码|抽抽乐|米游币|任务说明|会员册|评论装扮|创作赛|同人|讨论|服饰|预定|手办|粘土人|贩售/;

function isNoiseTitle(subject: string): boolean {
  return TITLE_BAD.test(subject);
}

/** 拉取米游社官方公告版块，按 last_id 翻页 */
async function fetchMiyoushePosts(gids: number, forumId: number): Promise<RawPost[]> {
  const posts = new Map<string, RawPost>();
  let lastId: string | undefined;

  for (let page = 0; page < LIST_PAGES; page++) {
    const url =
      `${API_BASE}/post/wapi/getForumPostList?forum_id=${forumId}&gids=${gids}` +
      `&size=20&sort_type=2` +
      (lastId ? `&last_id=${encodeURIComponent(lastId)}` : '');

    const res = await fetchJson<ApiResp<ForumListData>>(url, {
      headers: { Referer: REFERER },
      timeoutMs: 20000,
      retries: 3,
    });
    if (res.retcode !== 0 || !res.data) break;

    for (const item of res.data.list ?? []) {
      const p = item.post;
      if (p) posts.set(String(p.post_id), { ...p, origin: 'miyoushe' as const });
    }
    lastId = res.data.last_id;
    if (!lastId || res.data.is_last) break;
  }
  return [...posts.values()];
}

/** 拉取 HoYoLAB 的官方公告（getNewsList type=1），同样按 last_id 翻页 */
async function fetchLabPosts(gids: number): Promise<RawPost[]> {
  const posts = new Map<string, RawPost>();
  let lastId: string | undefined;

  for (let page = 0; page < LIST_PAGES; page++) {
    const url =
      `${LAB_API}/post/wapi/getNewsList?gids=${gids}&type=1&page_size=20` +
      (lastId ? `&last_id=${encodeURIComponent(lastId)}` : '');

    const res = await fetchJson<ApiResp<ForumListData>>(url, {
      headers: LAB_HEADERS,
      timeoutMs: 20000,
      retries: 3,
    });
    if (res.retcode !== 0 || !res.data) break;

    for (const item of res.data.list ?? []) {
      const p = item.post;
      if (p) posts.set(String(p.post_id), { ...p, origin: 'hoyolab' as const });
    }
    lastId = res.data.last_id;
    if (!lastId || res.data.is_last) break;
  }
  return [...posts.values()];
}

/**
 * 公告列表：米游社优先（国服，含国服特供活动），米游社不可用时回退 HoYoLAB。
 * GitHub Actions 里米游社经常整段 Connect Timeout，此时靠 HoYoLAB 保住数据。
 */
async function fetchForumPosts(gids: number, forumId: number): Promise<RawPost[]> {
  try {
    const posts = await fetchMiyoushePosts(gids, forumId);
    if (posts.length > 0) return posts;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[miyoushe] gids=${gids} 米游社列表不可用（${msg}），改用 HoYoLAB`);
  }
  return fetchLabPosts(gids);
}

/** 官方推荐帖（实时性最好，用来兜住还没进版块列表的新公告） */
async function fetchRecommended(gids: number): Promise<RawPost[]> {
  try {
    const res = await fetchJson<ApiResp<{ list?: Array<{ post_id: string; subject: string }> }>>(
      `${API_BASE}/post/wapi/getOfficialRecommendedPosts?gids=${gids}&page_size=5`,
      { headers: { Referer: REFERER }, timeoutMs: 15000 },
    );
    if (res.retcode !== 0 || !res.data) return [];
    return (res.data.list ?? []).map((p) => ({ post_id: p.post_id, subject: p.subject }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 详情串行队列（跨游戏共享，防止 retcode 1034）
// ---------------------------------------------------------------------------

let detailChain: Promise<unknown> = Promise.resolve();
let lastDetailAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchPostDetail(
  postId: string,
  origin: 'miyoushe' | 'hoyolab' = 'miyoushe',
): Promise<RawPost | null> {
  const task = async (): Promise<RawPost | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = DETAIL_GAP_MS - (Date.now() - lastDetailAt);
      if (wait > 0) await sleep(wait);
      lastDetailAt = Date.now();

      try {
        const url =
          origin === 'hoyolab'
            ? `${LAB_API}/post/wapi/getPostFull?post_id=${postId}&read=1`
            : `${API_STATIC}/post/wapi/getPostFull?post_id=${postId}&read=1`;
        const res = await fetchJson<ApiResp<PostFullData>>(url, {
          headers: origin === 'hoyolab' ? LAB_HEADERS : { Referer: REFERER },
          timeoutMs: 15000,
          retries: 1,
        });
        if (res.retcode === 0 && res.data?.post?.post) {
          return { ...res.data.post.post, origin };
        }
        if (res.retcode !== 1034) return null;
        // 1034 = 访问频率限制（HTTP 200），退避后再试
        await sleep(1000 * 2 ** attempt);
      } catch {
        await sleep(1500 * (attempt + 1));
      }
    }
    return null;
  };

  // 所有游戏共用一条串行链
  const p = detailChain.then(task, task);
  detailChain = p.catch(() => undefined);
  return p;
}

// ---------------------------------------------------------------------------
// 帖子 → Activity
// ---------------------------------------------------------------------------

function cleanName(subject: string): string {
  return subject
    .replace(/^\s*【[^】]{1,14}】\s*/, '') // 去掉开头的栏目名，如「【工具更新】」
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

const VERSION_TITLE = /版本更新|版本前瞻|更新公告|更新通知|更新说明|更新预告|预下载/;
const BANNER_HINT = /跃迁|祈愿|寻访|抽取|卡池|频段/;

function detectKind(subject: string, text: string): ActivityKind {
  // 标题决定版本类：正文里出现「版本更新后」的帖子太多（活动帖也这么写），不能作依据
  if (VERSION_TITLE.test(subject)) return 'version';

  const hay = `${subject}\n${text.slice(0, 1500)}`;
  if (BANNER_HINT.test(hay)) return 'banner';
  return 'event';
}

function parsePost(
  post: RawPost,
  game: GameId,
  path: string,
  versionTimes: Map<string, string>,
  baseYear: number,
): Activity[] {
  const subject = (post.subject ?? '').trim();
  const raw = post.content ?? '';
  // 少数「图片帖」的 content 直接是 {"imgs":[...]} 的 JSON，没有可解析的正文
  if (raw.trimStart().startsWith('{')) return [];
  const text = stripHtml(raw);
  if (!subject || !text) return [];

  const kind = detectKind(subject, text);
  const fallbackStart = post.created_at ? isoFromUnix(post.created_at) : null;
  const candidates = collectCandidates(
    text,
    versionTimes,
    baseYear,
    fallbackStart,
    VERSION_TITLE.test(subject),
  );
  let picked = pickRanges(candidates, kind);
  // 同一篇帖子里已经有完整区间时，丢掉「只有起点」的候选
  // （常见于「下一期将于 X 开启」这类附注，容易被当成本期活动）
  if (picked.some((r) => r.end)) picked = picked.filter((r) => r.end);
  if (picked.length === 0) return [];

  const name = cleanName(subject) || subject.slice(0, 80);
  const source = `https://www.miyoushe.com/${path}/article/${post.post_id}`;
  // 奖励描述只留前 120 字，避免把整段「温馨提示」塞进卡片
  const reward = extractReward(text)?.replace(/\s+/g, ' ').trim().slice(0, 120);
  const postId = String(post.post_id);

  return picked.map((range, i) => ({
    // 一个帖子解析出多个活动时加序号，保证 id 唯一
    id: picked.length > 1 ? `${game}:${postId}:${i + 1}` : `${game}:${postId}`,
    game,
    name,
    kind,
    start: range.start,
    end: range.end,
    ...(reward ? { reward } : {}),
    source,
    rawTitle: subject,
  }));
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------

/**
 * 抓取一款米游社系游戏的近期活动（限时活动 + 卡池 + 版本更新）。
 *
 * @param game  GameId（只支持 genshin / hsr / zzz）
 * @param gids  米游社游戏 id：原神 2、崩铁 6、绝区零 8
 * @param label 日志用名称
 */
export async function fetchMiyousheGame({
  game,
  gids,
  label,
}: {
  game: GameId;
  gids: number;
  label: string;
}): Promise<Activity[]> {
  if (game !== 'genshin' && game !== 'hsr' && game !== 'zzz') {
    throw new Error(`miyoushe 不支持的游戏：${game}`);
  }
  const conf = GAME_CONF[game];

  // 1) 版块列表 + 官方推荐帖合并去重
  const [forumPosts, recommended] = await Promise.all([
    fetchForumPosts(gids, conf.forumId),
    fetchRecommended(gids),
  ]);

  const seeds = new Map<string, RawPost>();
  for (const p of [...recommended, ...forumPosts]) seeds.set(String(p.post_id), p);

  // 2) 先按标题粗筛，减少详情请求（详情接口限频，能省则省）
  const recommendedIds = new Set(recommended.map((p) => String(p.post_id)));
  const candidates = [...seeds.values()].filter((p) => {
    const subject = p.subject ?? '';
    if (!subject || isNoiseTitle(subject)) return false;
    // 推荐帖常有不带「活动」字样的标题（如「「游赏耀星·漫兴」参与获得…」），只按黑名单过滤
    if (recommendedIds.has(String(p.post_id))) return true;
    return TITLE_GOOD.test(subject);
  });

  // 3) 拉详情（全局串行 + 限速）。先按「像不像活动公告」排序，再按发布时间倒序，
  //    并设上限，避免一次抓太多详情。
  const rank = (p: RawPost): number => {
    const t = p.subject ?? '';
    let score = 0;
    if (/版本更新|更新公告|更新说明|预下载/.test(t)) score += 2;
    if (/活动|祈愿|跃迁|频段|开启|上线/.test(t)) score += 1;
    return score;
  };
  candidates.sort(
    (a, b) => rank(b) - rank(a) || (b.created_at ?? 0) - (a.created_at ?? 0),
  );

  const details: RawPost[] = [];
  for (const p of candidates.slice(0, MAX_DETAIL_POSTS)) {
    const detail = await fetchPostDetail(String(p.post_id), p.origin ?? 'miyoushe');
    if (detail) details.push(detail);
  }

  // 4) 先建「版本号 → 版本更新时间」映射，再解析正文里的相对起点
  const versionTimes = collectVersionTimes(details);
  const baseYear = new Date().getFullYear();

  const activities: Activity[] = [];
  for (const post of details) {
    activities.push(...parsePost(post, game, conf.path, versionTimes, baseYear));
  }

  // 5) 去掉明显过期的条目（雷达只看近期），再按「类型 + 起止」去重：
  //    多篇公告会重复列同一段卡池（如「跃迁其一 / 其二」都会写返场时间）
  const cutoff = Date.now() - KEEP_DAYS_AFTER_END * 24 * 3600 * 1000;
  const fresh = activities.filter((a) => !a.end || Date.parse(a.end) >= cutoff);
  const unique = new Map<string, Activity>();
  for (const a of fresh) {
    const key = `${a.kind}|${a.start}|${a.end ?? ''}`;
    const prev = unique.get(key);
    // 同一区间多篇公告时，优先保留非「云游戏」版本的标题
    if (!prev || (prev.name.includes('云•星穹铁道') && !a.name.includes('云•星穹铁道'))) {
      unique.set(key, a);
    }
  }

  // 版本消息只留一条：多篇公告（云游戏版 / 预下载预告）会写同一个版本，
  // 优先保留带结束时间的版本区间，没有区间时才退回常驻条目
  const all = [...unique.values()];
  const versionHasRange = all.some((a) => a.kind === 'version' && a.end);
  const trimmed = versionHasRange
    ? all.filter((a) => a.kind !== 'version' || a.end)
    : all;

  if (process.env.DEBUG_RADAR) {
    console.log(
      `[miyoushe:${label}] 版块 ${forumPosts.length} 帖 / 候选 ${candidates.length} / ` +
        `详情 ${details.length} / 活动 ${unique.size} -> ${trimmed.length}`,
    );
  }

  return [...trimmed].sort((a, b) => a.start.localeCompare(b.start));
}
