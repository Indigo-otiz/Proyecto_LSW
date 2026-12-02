import type { ClosedBar, TechnicalPolicy } from './input.js';

export type LevelRole = 'SUPPORT' | 'RESISTANCE';
export interface Pivot {
  role: LevelRole;
  price: number;
  originIndex: number;
  originAt: string;
  confirmedIndex: number;
  confirmedAt: string;
}

/** Strict extrema on eligible bars. A pivot becomes known R bars AFTER its origin. */
export function detectPivots(bars: readonly ClosedBar[], policy: TechnicalPolicy): Pivot[] {
  const result: Pivot[] = [];
  const {pivotLeft: left, pivotRight: right} = policy;
  for (let i = left; i + right < bars.length; i++) {
    const center = bars[i]!;
    let support = true, resistance = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      support &&= center.candle.low < bars[j]!.candle.low;
      resistance &&= center.candle.high > bars[j]!.candle.high;
    }
    const base = {originIndex: i, originAt: center.candle.timestamp,
      confirmedIndex: i + right, confirmedAt: bars[i + right]!.closedAt};
    if (support) result.push({...base, role: 'SUPPORT', price: center.candle.low});
    if (resistance) result.push({...base, role: 'RESISTANCE', price: center.candle.high});
  }
  return result;
}
