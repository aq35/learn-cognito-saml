/**
 * Cedar ポリシーに渡す「リクエストのコンテキスト」。
 * 時刻判定は Cedar の中ではなくアプリ側で JST に変換してから渡す（Cedar に TZ 計算をさせない）。
 */
export interface RequestContext {
  hour: number;
  is_weekday: boolean;
}

export function buildRequestContext(now: Date, timeZone = 'Asia/Tokyo'): RequestContext {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  return { hour, is_weekday: !['Sat', 'Sun'].includes(weekday) };
}
