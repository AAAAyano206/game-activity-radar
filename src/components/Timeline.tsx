import { useEffect, useRef, useState } from 'react';
import type { Activity, GameId, RadarData } from '../../shared/types';
import { GAMES } from '../../shared/types';
import { addDays, daysBetween, fmtMD, isActive } from '../lib/date';

interface Props {
  data: RadarData;
  selectedGames: Set<GameId>;
  windowStart: Date;
  windowDays: number;
  onHover: (a: Activity | null, clientX?: number, clientY?: number) => void;
}

const LABEL_W = 132;
const TOP_H = 44;
const ROW_H = 26;
const BAR_H = 20;
const LANE_PAD = 10;
const MIN_LANE_H = 46;

interface Placed {
  activity: Activity;
  lane: number;
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 贪心分配子泳道：按开始时间排序，放进第一个已结束的 lane */
function layoutLanes(list: Activity[]): Placed[] {
  const sorted = [...list].sort((a, b) => a.start.localeCompare(b.start));
  const laneEnds: number[] = [];
  const out: Placed[] = [];
  for (const a of sorted) {
    const s = new Date(a.start).getTime();
    const e = a.end ? new Date(a.end).getTime() : Infinity;
    let lane = laneEnds.findIndex((end) => end <= s);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(e);
    } else {
      laneEnds[lane] = Math.max(laneEnds[lane], e);
    }
    out.push({ activity: a, lane });
  }
  return out;
}

export function Timeline({ data, selectedGames, windowStart, windowDays, onHover }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 1200;
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const windowEnd = addDays(windowStart, windowDays);
  const t0 = windowStart.getTime();
  const t1 = windowEnd.getTime();
  const chartW = Math.max(200, width - LABEL_W - 20);
  const x = (t: number) => LABEL_W + ((t - t0) / (t1 - t0)) * chartW;
  const xx = (t: number) => Math.max(LABEL_W, Math.min(LABEL_W + chartW, x(t)));

  const days = daysBetween(windowStart, windowEnd);
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  // 逐游戏计算泳道布局与高度
  const lanes = GAMES.filter((g) => selectedGames.has(g.id)).map((g) => {
    const placed = layoutLanes(
      (data.games[g.id] ?? []).filter((a) => {
        const s = new Date(a.start).getTime();
        const e = a.end ? new Date(a.end).getTime() : Infinity;
        return e >= t0 && s <= t1;
      }),
    );
    const rows = Math.max(1, placed.reduce((m, p) => Math.max(m, p.lane + 1), 0));
    return { meta: g, placed, rows, laneH: Math.max(MIN_LANE_H, rows * ROW_H + LANE_PAD * 2) };
  });

  let y = TOP_H;
  const laneTops = new Map<GameId, number>();
  for (const lane of lanes) {
    laneTops.set(lane.meta.id, y);
    y += lane.laneH;
  }
  const height = y + 8;

  const showLabelEvery = windowDays > 25 ? 3 : windowDays > 12 ? 2 : 1;

  return (
    <div className="timeline-wrap" ref={wrapRef}>
      <svg width={width} height={height} className="timeline-svg" role="img" aria-label="活动时间轴">
        {/* 周末/今天底色 */}
        {days.map((d, i) => {
          if (i >= days.length - 1) return null;
          const isToday = d.getTime() === todayStart.getTime();
          const isWeekend = d.getDay() === 0 || d.getDay() === 6;
          if (!isToday && !isWeekend) return null;
          return (
            <rect
              key={`col-${i}`}
              x={x(d.getTime())}
              y={TOP_H - 8}
              width={x(addDays(d, 1).getTime()) - x(d.getTime())}
              height={height - TOP_H + 8}
              fill={isToday ? 'rgba(255,214,102,0.10)' : 'rgba(255,255,255,0.025)'}
            />
          );
        })}

        {/* 每日竖线 + 刻度 */}
        {days.map((d, i) => {
          if (i >= days.length - 1) return null;
          const dx = x(d.getTime());
          return (
            <g key={`day-${i}`}>
              <line x1={dx} y1={TOP_H - 6} x2={dx} y2={height - 6} stroke="rgba(255,255,255,0.07)" strokeWidth={1} />
              {i % showLabelEvery === 0 && (
                <text x={dx + 4} y={20} className="axis-label">
                  {fmtMD(d)}
                </text>
              )}
            </g>
          );
        })}

        {/* 今天竖线 */}
        {todayStart.getTime() >= t0 && todayStart.getTime() <= t1 && (
          <g>
            <line
              x1={x(todayStart.getTime())}
              y1={TOP_H - 16}
              x2={x(todayStart.getTime())}
              y2={height - 6}
              stroke="#ffd666"
              strokeWidth={2}
              strokeDasharray="4 3"
            />
            <circle cx={x(todayStart.getTime())} cy={TOP_H - 16} r={4} fill="#ffd666" />
            <text x={x(todayStart.getTime()) + 8} y={TOP_H - 18} className="today-label">
              今天
            </text>
          </g>
        )}

        {/* 泳道 */}
        {lanes.map((lane, li) => {
          const top = laneTops.get(lane.meta.id)!;
          const laneY = top + LANE_PAD;
          const showLabel = li % 2 === 1;
          return (
            <g key={lane.meta.id}>
              {showLabel && (
                <rect x={0} y={top} width={LABEL_W + chartW + 20} height={lane.laneH} fill="rgba(255,255,255,0.02)" />
              )}
              <line
                x1={0}
                y1={top + lane.laneH}
                x2={LABEL_W + chartW + 20}
                y2={top + lane.laneH}
                stroke="rgba(255,255,255,0.07)"
              />
              <text x={12} y={top + lane.laneH / 2 + 5} className="lane-label">
                {lane.meta.shortName}
              </text>

              {lane.placed.map(({ activity, lane: row }) => {
                const s = new Date(activity.start).getTime();
                const e = activity.end ? new Date(activity.end).getTime() : t1;
                const x1 = xx(Math.max(s, t0));
                const x2 = Math.max(x1 + 2, xx(Math.min(e, t1)));
                const by = laneY + row * ROW_H;
                const active = isActive(activity.start, activity.end, now);
                const endSoon =
                  activity.end && new Date(activity.end).getTime() - now > 0 &&
                  new Date(activity.end).getTime() - now < 24 * 3600 * 1000;

                const color = lane.meta.color;
                const fill =
                  activity.kind === 'banner'
                    ? hexToRgba(color, 0.22)
                    : activity.kind === 'version'
                      ? 'rgba(255,214,102,0.18)'
                      : activity.kind === 'permanent'
                        ? 'rgba(255,255,255,0.06)'
                        : hexToRgba(color, 0.85);
                const stroke =
                  activity.kind === 'version'
                    ? '#ffd666'
                    : activity.kind === 'permanent'
                      ? 'rgba(255,255,255,0.25)'
                      : color;
                const textColor = activity.kind === 'event' ? '#0d1117' : '#e8ecf1';

                return (
                  <g
                    key={activity.id}
                    className={`bar${active ? ' bar-active' : ''}${endSoon ? ' bar-soon' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => window.open(activity.source, '_blank', 'noopener')}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') window.open(activity.source, '_blank', 'noopener');
                    }}
                    onMouseEnter={(ev) => onHover(activity, ev.clientX, ev.clientY)}
                    onMouseMove={(ev) => onHover(activity, ev.clientX, ev.clientY)}
                    onMouseLeave={() => onHover(null)}
                  >
                    <rect
                      x={x1}
                      y={by}
                      width={x2 - x1}
                      height={BAR_H}
                      rx={6}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={activity.kind === 'permanent' ? 1 : 0}
                      strokeDasharray={activity.kind === 'permanent' ? '3 3' : undefined}
                    />
                    {active && <rect x={x1} y={by} width={3} height={BAR_H} rx={1.5} fill="#ffd666" />}
                    {x2 - x1 > 74 && (
                      <text x={x1 + 8} y={by + BAR_H / 2 + 4} className="bar-text" fill={textColor}>
                        {activity.kind === 'banner' ? '✦ ' : ''}
                        {activity.name.length > 26 ? activity.name.slice(0, 26) + '…' : activity.name}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          );
        })}

        {/* 顶部时间轴基线 */}
        <line x1={LABEL_W} y1={TOP_H - 6} x2={LABEL_W + chartW} y2={TOP_H - 6} stroke="rgba(255,255,255,0.15)" />
      </svg>
      <div className="legend">
        {GAMES.filter((g) => selectedGames.has(g.id)).map((g) => (
          <span key={g.id} className="legend-item">
            <i style={{ background: g.color }} />
            {g.shortName}
          </span>
        ))}
        <span className="legend-item legend-note">
          <i style={{ background: 'rgba(255,214,102,0.6)', border: '1px solid #ffd666' }} />
          版本更新
        </span>
        <span className="legend-item legend-note">
          <i style={{ background: 'rgba(255,255,255,0.1)', border: '1px dashed rgba(255,255,255,0.4)' }} />
          常驻
        </span>
      </div>
      <p className="hint">
        悬停活动条查看详情 · 点击打开公告 · 亮色描边 = 24 小时内结束
      </p>
    </div>
  );
}
