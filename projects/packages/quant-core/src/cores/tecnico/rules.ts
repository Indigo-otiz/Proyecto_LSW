import type { Availability, CoreStrategy } from '@sixseven/contracts';
import { available, unavailable } from '@sixseven/contracts';
import type { TechnicalLevel } from './levels.js';
import { finite } from './levels.js';

export interface TechnicalSelection { support: TechnicalLevel | null; resistance: TechnicalLevel | null }
export interface HorizontalChannel { width: number; position: number }
export interface TechnicalRule { passed: boolean; code: string; observed: number | string; threshold: number | string }

/** Nearest VALID level on each side; strength never substitutes a distant level. */
export function selectLevels(levels: readonly TechnicalLevel[], spot: number): TechnicalSelection {
  const tie = (a: TechnicalLevel, b: TechnicalLevel) => b.touches.length - a.touches.length
    || Date.parse(b.availableAt!) - Date.parse(a.availableAt!) || Date.parse(a.anchorAt) - Date.parse(b.anchorAt);
  const support = levels.filter(x => x.validated && x.role === 'SUPPORT' && x.price <= spot)
    .sort((a,b) => b.price - a.price || tie(a,b))[0] ?? null;
  const resistance = levels.filter(x => x.validated && x.role === 'RESISTANCE' && x.price >= spot)
    .sort((a,b) => a.price - b.price || tie(a,b))[0] ?? null;
  return {support, resistance};
}

/** Inputs are validated by input.ts. No epsilon or rounding changes a boundary decision. */
export function evaluateTechnicalRule(strategy: CoreStrategy, spot: number, strike: number | undefined,
  maxDistance: number | undefined, selection: TechnicalSelection): TechnicalRule {
  if (strategy === 'CASH_SECURED_PUT') {
    if (!selection.support) return {passed: false, code: 'NO_VALID_SUPPORT', observed: 'NO_VALID_SUPPORT', threshold: 'strike < support'};
    return {passed: strike! < selection.support.price, code: 'CSP_STRICT_SUPPORT', observed: strike!, threshold: selection.support.price};
  }
  if (!selection.resistance) return {passed: false, code: 'NO_VALID_RESISTANCE', observed: 'NO_VALID_RESISTANCE', threshold: 'resistance >= spot'};
  const distance = finite((selection.resistance.price - spot) / selection.resistance.price, 'ccDistance');
  return {passed: distance <= maxDistance!, code: 'CC_DISTANCE', observed: distance, threshold: maxDistance!};
}

export function describeChannel(selection: TechnicalSelection, spot: number): Availability<HorizontalChannel> {
  const {support, resistance} = selection;
  if (!support || !resistance || support.price >= resistance.price) return unavailable('NOT_APPLICABLE');
  const width = finite(resistance.price - support.price, 'channelWidth');
  const position = finite((spot - support.price) / width, 'channelPosition');
  return available({width, position});
}
