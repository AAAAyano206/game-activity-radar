/**
 * 六款游戏活动雷达 —— 共享类型定义
 * 抓取器与前端共用，保持单一事实来源。
 */

export type GameId =
  | 'genshin'   // 原神
  | 'hsr'       // 崩坏：星穹铁道
  | 'zzz'       // 绝区零
  | 'arknights' // 明日方舟
  | 'endfield'  // 明日方舟：终末地
  | 'wuwa';     // 鸣潮

export interface GameMeta {
  id: GameId;
  name: string;
  shortName: string;
  /** 主色，用于泳道与活动条 */
  color: string;
}

export const GAMES: GameMeta[] = [
  { id: 'genshin',   name: '原神',           shortName: '原神',   color: '#4f9de0' },
  { id: 'hsr',       name: '崩坏：星穹铁道',  shortName: '崩铁',   color: '#d8a94a' },
  { id: 'zzz',       name: '绝区零',         shortName: '绝区零', color: '#e86956' },
  { id: 'arknights', name: '明日方舟',       shortName: '方舟',   color: '#8a8f99' },
  { id: 'endfield',  name: '明日方舟：终末地', shortName: '终末地', color: '#5fb3a1' },
  { id: 'wuwa',      name: '鸣潮',           shortName: '鸣潮',   color: '#9b7ef2' },
];

export type ActivityKind = 'event' | 'banner' | 'version' | 'permanent' | 'notice';

export const KIND_LABEL: Record<ActivityKind, string> = {
  event: '限时活动',
  banner: '卡池',
  version: '版本更新',
  permanent: '常驻',
  notice: '公告',
};

export interface Activity {
  /** 稳定唯一 id：`<game>:<源内 id>` */
  id: string;
  game: GameId;
  name: string;
  kind: ActivityKind;
  /** ISO 8601，带 +08:00 时区，例如 2026-11-30T10:00:00+08:00 */
  start: string;
  /** ISO 8601；null 表示常驻或未知结束 */
  end: string | null;
  /** 奖励 / 参与条件摘要，可为空 */
  reward?: string;
  /** 玩法 / 攻略摘要，可为空 */
  guide?: string;
  /** 来源链接 */
  source: string;
  /** 原始标题（便于排查） */
  rawTitle?: string;
}

export interface GameFetchStatus {
  game: GameId;
  ok: boolean;
  fetchedAt: string;
  error?: string;
  /** 该游戏解析出的活动数 */
  count: number;
}

export interface RadarData {
  generatedAt: string;
  games: Record<GameId, Activity[]>;
  status: Record<GameId, GameFetchStatus>;
}
