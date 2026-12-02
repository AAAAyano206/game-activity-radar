/**
 * 抓取入口：跑完 6 个 adapter，合并写入 data/activities.json。
 *
 * 用法：node scripts/fetch.ts [--only=genshin,hsr]
 *
 * 容错策略：某个源失败时，若旧数据里有该游戏的活动就沿用旧数据并标注 error，
 * 保证页面不会因为单个源坏掉而空白。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES, type Activity, type GameFetchStatus, type GameId, type RadarData } from '../shared/types.ts';
import { adapters } from './sources/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'public', 'data');
const OUT = join(DATA_DIR, 'activities.json');

/** 只保留最近 30 天内结束 / 或仍在进行 / 未来的活动，避免数据文件越积越大 */
const KEEP_PAST_DAYS = 30;

function isRecent(a: Activity, nowMs: number): boolean {
  const endMs = a.end ? Date.parse(a.end) : null;
  const startMs = Date.parse(a.start);
  if (!Number.isFinite(startMs)) return false;
  if (endMs !== null && Number.isFinite(endMs)) return endMs >= nowMs - KEEP_PAST_DAYS * 86_400_000;
  return startMs >= nowMs - KEEP_PAST_DAYS * 86_400_000;
}

const ONLY = process.argv
  .find((a) => a.startsWith('--only='))
  ?.slice('--only='.length)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean) as GameId[] | undefined;

async function readOld(): Promise<RadarData | null> {
  try {
    const txt = await readFile(OUT, 'utf8');
    return JSON.parse(txt) as RadarData;
  } catch {
    return null;
  }
}

function sortActivities(list: Activity[]): Activity[] {
  return [...list].sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
}

/** 版本更新公告常常只写开始时间（维护一般数小时），给个兜底结束点 */
const VERSION_FALLBACK_HOURS = 5;

function shiftIso(iso: string, hours: number): string {
  // +08:00 墙钟时间：先加 hours，再加 8 小时偏移，用 UTC getter 取值
  const d = new Date(Date.parse(iso) + (hours + 8) * 3_600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00+08:00`
  );
}

/**
 * 「其一 / 其二」这类多期公告可能被解析出「整体区间」和「本期区间」两条，
 * 同标题同结束时间只保留开始更晚的那条，避免图上出现重复横条。
 */
function dedupeActivities(list: Activity[]): Activity[] {
  const byId = new Map<string, Activity>();
  for (const a of list) if (!byId.has(a.id)) byId.set(a.id, a);

  const byTitle = new Map<string, Activity>();
  for (const a of byId.values()) {
    const key = `${a.game}|${a.kind}|${a.name}|${a.end ?? ''}`;
    const prev = byTitle.get(key);
    if (!prev || a.start > prev.start) byTitle.set(key, a);
  }

  // 同一标题下若同时有「整体区间」和「某一期区间」（跃迁其一/其二常见），
  // 丢弃被更窄区间包含的超集，只留精确的那条。
  const groups = new Map<string, Activity[]>();
  for (const a of byTitle.values()) {
    const key = `${a.game}|${a.kind}|${a.name}`;
    const arr = groups.get(key) ?? [];
    arr.push(a);
    groups.set(key, arr);
  }

  const out: Activity[] = [];
  for (const arr of groups.values()) {
    const endOf = (a: Activity) => a.end ?? '9999-12-31T23:59:00+08:00';
    for (const a of arr) {
      const isSuper = arr.some(
        (b) =>
          b !== a &&
          a.start <= b.start &&
          endOf(a) >= endOf(b) &&
          !(a.start === b.start && a.end === b.end),
      );
      if (!isSuper) out.push(a);
    }
  }
  return out;
}

async function main(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const old = await readOld();
  const now = new Date().toISOString();

  const games: Record<string, Activity[]> = {};
  const status: Record<string, GameFetchStatus> = {};

  const targets = adapters.filter((a) => !ONLY || ONLY.includes(a.game));

  await Promise.all(
    targets.map(async (adapter) => {
      const started = Date.now();
      try {
        const activities = await adapter.fetchActivities();
        const nowMs = Date.now();
        const clean = activities
          .filter((a) => a.id && a.name && a.start && isRecent(a, nowMs))
          .map((a) => ({
            ...a,
            name: a.name.replace(/\s+/g, ' ').trim().slice(0, 80),
          }));
        const fetched = dedupeActivities(
          clean.map((a) =>
            a.kind === 'version' && !a.end
              ? { ...a, end: shiftIso(a.start, VERSION_FALLBACK_HOURS) }
              : a,
          ),
        );

        // 和旧数据合并：GitHub Actions 里偶尔有个别详情请求失败，
        // 合并能保住之前抓到的活动，不会因为一次网络抖动就少几条。
        const oldList = old?.games[adapter.game] ?? [];
        const byId = new Map(oldList.map((a) => [a.id, a]));
        for (const a of fetched) byId.set(a.id, a);
        // 合并旧条目后再去一次重，旧数据里的超集也会被精确区间替换掉
        const unique = dedupeActivities(Array.from(byId.values())).filter((a) => isRecent(a, nowMs));

        if (fetched.length === 0 && oldList.length) {
          // 解析结果为空，多半是页面结构变了；沿用旧数据并给出警告
          games[adapter.game] = dedupeActivities(oldList);
          status[adapter.game] = {
            game: adapter.game,
            ok: false,
            fetchedAt: now,
            error: `解析结果为空（${Date.now() - started}ms），沿用旧数据`,
            count: oldList.length,
          };
          console.warn(`[warn] ${adapter.label}: 解析到 0 条，沿用旧数据`);
        } else {
          games[adapter.game] = unique;
          status[adapter.game] = {
            game: adapter.game,
            ok: true,
            fetchedAt: now,
            count: unique.length,
          };
          console.log(`[ok]   ${adapter.label}: 抓到 ${fetched.length} 条，合并后 ${unique.length} 条`);
        }
      } catch (err) {
        const cause =
          err instanceof Error && err.cause instanceof Error ? `（cause: ${err.cause.message}）` : '';
        const msg = (err instanceof Error ? err.message : String(err)) + cause;
        const oldList = old?.games[adapter.game] ?? [];
        games[adapter.game] = dedupeActivities(oldList);
        status[adapter.game] = {
          game: adapter.game,
          ok: false,
          fetchedAt: now,
          error: msg,
          count: oldList.length,
        };
        console.error(`[fail] ${adapter.label}: ${msg}${oldList.length ? `（沿用旧数据 ${oldList.length} 条）` : ''}`);
      }
    }),
  );

  // 未参与本次抓取的（--only 模式）沿用旧数据
  for (const g of GAMES) {
    if (!(g.id in games)) {
      games[g.id] = old?.games[g.id] ?? [];
      status[g.id] = old?.status[g.id] ?? {
        game: g.id,
        ok: false,
        fetchedAt: now,
        error: '本次未抓取',
        count: 0,
      };
    }
  }

  for (const g of GAMES) {
    games[g.id] = sortActivities(games[g.id] ?? []);
  }

  const data: RadarData = {
    generatedAt: now,
    games: games as Record<GameId, Activity[]>,
    status: status as Record<GameId, GameFetchStatus>,
  };

  await writeFile(OUT, JSON.stringify(data, null, 2) + '\n', 'utf8');
  const total = Object.values(games).reduce((n, list) => n + list.length, 0);
  console.log(`\n写入 ${OUT}，共 ${total} 条活动`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
