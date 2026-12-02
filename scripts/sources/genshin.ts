import type { Activity } from '../../shared/types.ts';
import type { SourceAdapter } from './types.ts';

/** 米游社系（原神 / 崩铁 / 绝区零）通用抓取逻辑见 miyoushe.ts */
export const genshinAdapter: SourceAdapter = {
  game: 'genshin',
  label: '原神',
  async fetchActivities(): Promise<Activity[]> {
    const { fetchMiyousheGame } = await import('./miyoushe.ts');
    return fetchMiyousheGame({
      game: 'genshin',
      gids: 2,
      label: '原神',
    });
  },
};
