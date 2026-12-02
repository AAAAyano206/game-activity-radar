import type { Activity } from '../../shared/types';
import { GAMES, KIND_LABEL } from '../../shared/types';
import { fmtMDHM, fmtRemaining } from '../lib/date';

interface Props {
  activity: Activity | null;
  x: number;
  y: number;
}

export function Tooltip({ activity, x, y }: Props) {
  if (!activity) return null;
  const game = GAMES.find((g) => g.id === activity.game);
  const now = Date.now();
  const endMs = activity.end ? new Date(activity.end).getTime() : null;
  const remain = endMs ? endMs - now : null;
  const urgent = remain !== null && remain > 0 && remain < 24 * 3600 * 1000;

  // 防止贴边溢出
  const left = Math.min(x + 16, window.innerWidth - 320);
  const top = Math.min(y + 16, window.innerHeight - 260);

  return (
    <div className="tooltip" style={{ left, top }}>
      <div className="tooltip-head">
        <i className="dot" style={{ background: game?.color }} />
        <span className="tooltip-game">{game?.name}</span>
        <span className="tooltip-kind">{KIND_LABEL[activity.kind]}</span>
      </div>
      <div className="tooltip-name">{activity.name}</div>
      <div className="tooltip-time">
        <span>开始 {fmtMDHM(new Date(activity.start))}</span>
        <span>结束 {activity.end ? fmtMDHM(new Date(activity.end)) : '常驻'}</span>
      </div>
      {remain !== null && (
        <div className={`tooltip-remain${urgent ? ' urgent' : ''}`}>
          {remain > 0 ? `还剩 ${fmtRemaining(remain)}` : '已结束'}
        </div>
      )}
      {activity.reward && <div className="tooltip-reward">奖励：{activity.reward}</div>}
      {activity.guide && <div className="tooltip-guide">玩法：{activity.guide}</div>}
      <div className="tooltip-hint">点击活动条打开公告 ↗</div>
    </div>
  );
}
