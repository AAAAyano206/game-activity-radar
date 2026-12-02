import type { RadarData } from '../../shared/types';
import { GAMES, type GameId } from '../../shared/types';

/** 抓取器写入的静态数据地址 */
const DATA_URL = 'data/activities.json';

export interface LoadResult {
  data: RadarData | null;
  error: string | null;
}

export async function loadRadarData(): Promise<LoadResult> {
  try {
    const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as RadarData;
    // 补全缺失的游戏键，避免旧数据格式导致页面崩
    for (const g of GAMES) {
      if (!data.games[g.id]) data.games[g.id] = [];
      if (!data.status[g.id]) {
        data.status[g.id] = {
          game: g.id,
          ok: false,
          fetchedAt: data.generatedAt ?? new Date().toISOString(),
          error: '无数据',
          count: 0,
        };
      }
    }
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export function allActivities(data: RadarData): { game: GameId; count: number }[] {
  return GAMES.map((g) => ({ game: g.id, count: data.games[g.id]?.length ?? 0 }));
}
