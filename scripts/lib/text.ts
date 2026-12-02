/**
 * 文本清洗工具：把公告 HTML 变成可读纯文本，抽取奖励/攻略摘要。
 */

/** 粗暴去标签 + 实体解码 */
export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|table|section)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, '—')
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 截取首个匹配片段附近的文本 */
export function excerpt(text: string, keyword: string | RegExp, before = 0, after = 160): string | null {
  const re = typeof keyword === 'string' ? new RegExp(keyword) : keyword;
  const m = re.exec(text);
  if (!m) return null;
  const start = Math.max(0, m.index - before);
  const end = Math.min(text.length, m.index + m[0].length + after);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/** 抽取「奖励」相关摘要 */
export function extractReward(text: string): string | undefined {
  const hit = excerpt(text, /(?:活动奖励|奖励|可获得|完成.{0,10}获得)[：:\s]/, 0, 180);
  if (!hit) return undefined;
  // 去掉换行与多余空白
  return hit.slice(0, 180);
}
