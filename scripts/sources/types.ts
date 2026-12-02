import type { Activity, GameId } from '../../shared/types.ts';

export interface SourceAdapter {
  game: GameId;
  /** 日志里用的名称 */
  label: string;
  fetchActivities(): Promise<Activity[]>;
}
