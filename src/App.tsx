import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GAMES, type Activity, type GameId, type RadarData } from '../shared/types';
import { loadRadarData } from './lib/data';
import { Timeline } from './components/Timeline';
import { TodayPanel } from './components/TodayPanel';
import { Tooltip } from './components/Tooltip';
import { addDays, fmtMDHM, fmtRemaining, startOfToday } from './lib/date';

const HOVER_BAND_MS = 24 * 3600 * 1000;
const GAMES_KEY = 'radar-games-v1';

function todayLabel(): string {
  const d = new Date();
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 周${wd}`;
}

function loadSelectedGames(): Set<GameId> {
  try {
    const raw = localStorage.getItem(GAMES_KEY);
    if (raw) {
      const list = JSON.parse(raw) as GameId[];
      const set = new Set(list.filter((g) => GAMES.some((x) => x.id === g)));
      if (set.size > 0) return set;
    }
  } catch {
    /* ignore */
  }
  return new Set(GAMES.map((g) => g.id));
}

export function App() {
  const [data, setData] = useState<RadarData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedGames, setSelectedGames] = useState<Set<GameId>>(loadSelectedGames);
  const [futureDays, setFutureDays] = useState(14);
  const [offsetWeeks, setOffsetWeeks] = useState(0);
  const [hover, setHover] = useState<{ activity: Activity; x: number; y: number } | null>(null);
  const [notifyEnabled, setNotifyEnabled] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted',
  );
  const remindedRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    const res = await loadRadarData();
    if (res.data) {
      setData(res.data);
      setError(null);
    } else {
      setError(res.error ?? '加载失败');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 记录筛选选择
  useEffect(() => {
    localStorage.setItem(GAMES_KEY, JSON.stringify([...selectedGames]));
  }, [selectedGames]);

  // 结束前提醒（浏览器通知）
  useEffect(() => {
    if (!data) return;
    const check = () => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const now = Date.now();
      for (const g of GAMES) {
        for (const a of data.games[g.id] ?? []) {
          if (!a.end) continue;
          const remain = new Date(a.end).getTime() - now;
          if (remain > 0 && remain <= HOVER_BAND_MS) {
            const key = `${a.id}:${a.end}`;
            if (!remindedRef.current.has(key)) {
              remindedRef.current.add(key);
              new Notification(`${g.name} · ${a.name}`, {
                body: `还剩 ${fmtRemaining(remain)} 结束`,
                tag: `${a.id}:${a.end}`,
              });
            }
          }
        }
      }
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [data]);

  const toggleGame = (id: GameId) => {
    setSelectedGames((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const windowStart = useMemo(
    () => addDays(startOfToday(), -3 + offsetWeeks * 7),
    [offsetWeeks],
  );
  const windowDays = 3 + futureDays;

  const onHover = useCallback((activity: Activity | null, clientX?: number, clientY?: number) => {
    setHover(activity ? { activity, x: clientX ?? 0, y: clientY ?? 0 } : null);
  }, []);

  const requestNotify = async () => {
    if (typeof Notification === 'undefined') return;
    const p = await Notification.requestPermission();
    setNotifyEnabled(p === 'granted');
  };

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const g of GAMES) m[g.id] = data?.games[g.id]?.length ?? 0;
    return m;
  }, [data]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>游戏活动雷达</h1>
          <span className="today-text">{todayLabel()}</span>
        </div>
        <div className="topbar-right">
          {data && (
            <span className={`updated${error ? ' stale' : ''}`} title="数据抓取时间">
              数据更新：{fmtMDHM(new Date(data.generatedAt))}
            </span>
          )}
          <button className="btn" onClick={() => void load()} disabled={loading}>
            {loading ? '刷新中…' : '刷新数据'}
          </button>
          {!notifyEnabled && typeof Notification !== 'undefined' && Notification.permission !== 'denied' && (
            <button className="btn btn-accent" onClick={() => void requestNotify()}>
              开启结束提醒
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="banner error">
          数据加载失败喵：{error}
          <button className="btn btn-small" onClick={() => void load()}>
            重试
          </button>
        </div>
      )}

      <div className="controls">
        <div className="game-chips">
          {GAMES.map((g) => {
            const on = selectedGames.has(g.id);
            const status = data?.status[g.id];
            return (
              <button
                key={g.id}
                className={`chip${on ? ' on' : ''}`}
                onClick={() => toggleGame(g.id)}
                title={status?.ok ? `已抓取 ${status.count} 条` : status?.error ?? '暂无数据'}
              >
                <i className="dot" style={{ background: g.color, opacity: on ? 1 : 0.3 }} />
                {g.shortName}
                <span className="chip-count">{counts[g.id]}</span>
                {status && !status.ok && <span className="chip-warn">!</span>}
              </button>
            );
          })}
        </div>
        <div className="window-btns">
          {[7, 14, 30].map((d) => (
            <button
              key={d}
              className={`btn btn-small${futureDays === d ? ' active' : ''}`}
              onClick={() => setFutureDays(d)}
            >
              {d} 天
            </button>
          ))}
          <span className="sep" />
          <button className="btn btn-small" onClick={() => setOffsetWeeks((w) => w - 1)}>
            ← 上周
          </button>
          <button className="btn btn-small" onClick={() => setOffsetWeeks(0)} disabled={offsetWeeks === 0}>
            回到今天
          </button>
          <button className="btn btn-small" onClick={() => setOffsetWeeks((w) => w + 1)}>
            下周 →
          </button>
        </div>
      </div>

      <main className="main">
        <section className="timeline-area">
          {loading && !data ? (
            <div className="placeholder">正在加载数据…</div>
          ) : data ? (
            <Timeline
              data={data}
              selectedGames={selectedGames}
              windowStart={windowStart}
              windowDays={windowDays}
              onHover={onHover}
            />
          ) : (
            <div className="placeholder">没有数据</div>
          )}
        </section>
        {data && <TodayPanel data={data} selectedGames={selectedGames} onHover={onHover} />}
      </main>

      <Tooltip activity={hover?.activity ?? null} x={hover?.x ?? 0} y={hover?.y ?? 0} />

      <footer className="footer">
        数据来源：各游戏官方公告（米游社 / 鹰角网络 / 鸣潮官网） · 抓取结果仅供参考，以游戏内公告为准
      </footer>
    </div>
  );
}
