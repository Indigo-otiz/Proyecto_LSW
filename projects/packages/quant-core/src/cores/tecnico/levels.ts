import type { ClosedBar, TechnicalPolicy } from './input.js';
import type { Pivot, LevelRole } from './pivots.js';

export class TechnicalCalculationError extends Error {
  constructor(public readonly path: string) { super(`Nonfinite technical calculation: ${path}`); this.name = 'TechnicalCalculationError'; }
}
export function finite(value: number, path: string): number {
  if (!Number.isFinite(value)) throw new TechnicalCalculationError(path);
  return value;
}
export interface TouchDecision { pivot: Pivot; accepted: boolean; reason: 'ACCEPTED' | 'BEFORE_BREAK' | 'TOO_CLOSE' }
export interface TechnicalLevel {
  role: LevelRole;
  anchor: number;
  anchorAt: string;
  price: number;
  lower: number;
  upper: number;
  members: Pivot[];
  touches: Pivot[];
  decisions: TouchDecision[];
  lastBreakIndex: number | null;
  lastBreakAt: string | null;
  priceDefinedAt: string;
  validFrom: string | null;
  availableAt: string | null;
  validated: boolean;
}

/** Fixed anchor prevents 100→101→102 chaining at t=.01. Work on copies, per role. */
export function buildLevels(pivots: readonly Pivot[], bars: readonly ClosedBar[], policy: TechnicalPolicy): TechnicalLevel[] {
  const levels: TechnicalLevel[] = [];
  for (const role of ['SUPPORT', 'RESISTANCE'] as const) {
    const sorted = pivots.filter(x => x.role === role).sort((a,b) => a.price - b.price || a.originIndex - b.originIndex);
    const groups: Pivot[][] = [];
    for (const pivot of sorted) {
      const group = groups.at(-1);
      if (!group || finite((pivot.price - group[0]!.price) / group[0]!.price, 'groupDistance') > policy.levelToleranceFraction)
        groups.push([pivot]);
      else group.push(pivot);
    }
    for (const members of groups) {
      const anchor = members[0]!, max = members.at(-1)!;
      const price = finite(anchor.price + (max.price - anchor.price) / 2, 'levelPrice');
      const lower = finite(price * (1 - policy.levelToleranceFraction), 'lower');
      const upper = finite(price * (1 + policy.levelToleranceFraction), 'upper');
      if (lower <= 0) throw new TechnicalCalculationError('lower');
      const chronological = [...members].sort((a,b) => a.confirmedIndex - b.confirmedIndex || a.originIndex - b.originIndex);
      let touches: Pivot[] = [], lastBreakIndex: number | null = null, lastBreakAt: string | null = null;
      const decisions: TouchDecision[] = [];
      // Rupture takes priority over confirmations on the same bar. A delayed old
      // pivot cannot resurrect tests invalidated while its right window was open.
      let event = 0;
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i]!;
        if (role === 'SUPPORT' ? bar.candle.close < lower : bar.candle.close > upper) {
          touches = []; lastBreakIndex = i; lastBreakAt = bar.closedAt;
        }
        while (event < chronological.length && chronological[event]!.confirmedIndex === i) {
          const pivot = chronological[event++]!;
          const reason = lastBreakIndex !== null && pivot.originIndex <= lastBreakIndex ? 'BEFORE_BREAK'
            : touches.length && pivot.originIndex - touches.at(-1)!.originIndex < policy.minTouchSeparationBars ? 'TOO_CLOSE' : 'ACCEPTED';
          decisions.push({pivot, accepted: reason === 'ACCEPTED', reason});
          if (reason === 'ACCEPTED') touches.push(pivot);
        }
      }
      const priceDefinedAt = chronological.at(-1)!.confirmedAt;
      const validFrom = touches.length >= 2 ? touches[1]!.confirmedAt : null;
      const availableAt = validFrom ? new Date(Math.max(Date.parse(priceDefinedAt), Date.parse(validFrom))).toISOString() : null;
      levels.push({role, anchor: anchor.price, anchorAt: anchor.originAt, price, lower, upper,
        members, touches, decisions, lastBreakIndex, lastBreakAt, priceDefinedAt, validFrom, availableAt, validated: touches.length >= 2});
    }
  }
  return levels;
}
