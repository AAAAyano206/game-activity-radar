import type { Activity } from '../../shared/types.ts';
import type { SourceAdapter } from './types.ts';

export const hsrAdapter: SourceAdapter = {
  game: 'hsr',
  label: '崩坏：星穹铁道',
  async fetchActivities(): Promise<Activity[]> {
    const { fetchMiyousheGame } = await import('./miyoushe.ts');
    return fetchMiyousheGame({
      game: 'hsr',
      gids: 6,
      label: '崩坏：星穹铁道',
    });
  },
};
