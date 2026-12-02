import type { Activity } from '../../shared/types.ts';
import type { SourceAdapter } from './types.ts';

export const zzzAdapter: SourceAdapter = {
  game: 'zzz',
  label: '绝区零',
  async fetchActivities(): Promise<Activity[]> {
    const { fetchMiyousheGame } = await import('./miyoushe.ts');
    return fetchMiyousheGame({
      game: 'zzz',
      gids: 8,
      label: '绝区零',
    });
  },
};
