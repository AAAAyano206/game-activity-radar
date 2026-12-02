import { useState } from 'react';
import type { Activity, GameId, RadarData } from '../../shared/types';
import { GAMES } from '../../shared/types';
import { fmtMDHM, fmtRemaining, isActive } from '../lib/date';

interface Props {
  data: RadarData;
  selectedGames: Set<GameId>;
  onHover: (a: Activity | null, clientX?: number, clientY?: number) => void;
}

interface Item {
  activity: Activity;
  gameColor: string;
  gameName: string;
}

export function TodayPanel({ data, selectedGames, onHover }: Props) {
  const [onlyEvents, setOnlyEvents] = useState(false);
  const now = Date.now();
  const items: Item[] = [];
  for (const g of GAMES) {
    if (!selectedGames.has(g.id)) continue;
    for (const a of data.games[g.id] ?? []) {
      if (isActive(a.start, a.end, now)) {
        items.push({ activity: a, gameColor: g.color, gameName: g.shortName });
      }
    }
  }
  items.sort((a, b) => {
    const ae = a.activity.end ? new Date(a.activity.end).getTime() : Infinity;
    const be = b.activity.end ? new Date(b.activity.end).getTime() : Infinity;
    return ae - be;
  });
  const shown = onlyEvents ? items.filter((i) => i.activity.kind === 'event') : items;

  return (
    <aside className="today-panel">
      <div className="today-head">
        <h2>今天在做</h2>
        <button
          type="button"
          className={`today-filter${onlyEvents ? ' on' : ''}`}
          onClick={() => setOnlyEvents((v) => !v)}
          title="只看限时活动（签到 / 挑战 / 网页活动）"
        >
          只看限时
        </button>
        <span className="today-count">{shown.length} 个进行中</span>
      </div>
      {shown.length === 0 ? (
        <p className="empty">今天没有进行中的限时活动喵 ( ˘ω˘ )</p>
      ) : (
        <ul className="today-list">
          {shown.map(({ activity, gameColor, gameName }) => {
            const endMs = activity.end ? new Date(activity.end).getTime() : null;
            const remain = endMs ? endMs - now : null;
            const urgent = remain !== null && remain < 24 * 3600 * 1000;
            const s = new Date(activity.start).getTime();
            const e = endMs ?? now + 1;
            const progress = Math.min(100, Math.max(0, ((now - s) / (e - s)) * 100));
            return (
              <li
                key={activity.id}
                className={`today-item${urgent ? ' urgent' : ''}`}
                onClick={() => window.open(activity.source, '_blank', 'noopener')}
                onMouseEnter={(ev) => onHover(activity, ev.clientX, ev.clientY)}
                onMouseMove={(ev) => onHover(activity, ev.clientX, ev.clientY)}
                onMouseLeave={() => onHover(null)}
              >
                <div className="today-item-top">
                  <i className="dot" style={{ background: gameColor }} />
                  <span className="today-game">{gameName}</span>
                  <span className={`remain${urgent ? ' remain-urgent' : ''}`}>
                    {remain === null ? '常驻' : remain > 0 ? `剩 ${fmtRemaining(remain)}` : '已结束'}
                  </span>
                </div>
                <div className="today-name">{activity.name}</div>
                <div className="today-meta">
                  <span>{activity.end ? `结束 ${fmtMDHM(new Date(activity.end))}` : '无结束时间'}</span>
                </div>
                {remain !== null && (
                  <div className="progress">
                    <div
                      className="progress-bar"
                      style={{ width: `${progress}%`, background: urgent ? '#e86956' : gameColor }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
