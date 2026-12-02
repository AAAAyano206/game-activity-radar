import type { SourceAdapter } from './types.ts';
import { genshinAdapter } from './genshin.ts';
import { hsrAdapter } from './hsr.ts';
import { zzzAdapter } from './zzz.ts';
import { arknightsAdapter } from './arknights.ts';
import { endfieldAdapter } from './endfield.ts';
import { wuwaAdapter } from './wuwa.ts';

export const adapters: SourceAdapter[] = [
  genshinAdapter,
  hsrAdapter,
  zzzAdapter,
  arknightsAdapter,
  endfieldAdapter,
  wuwaAdapter,
];
