import { CoreResultDTOSchema, unavailable } from '@sixseven/contracts';
import type { Availability, CoreResultDTO, CoreEvaluationContext, CoreEvidence, CoreEvidenceOutcome } from '@sixseven/contracts';
import { validateTechnicalInput } from './input.js';
import type { InputIssue } from './input.js';
import { detectPivots } from './pivots.js';
import type { Pivot } from './pivots.js';
import { buildLevels, TechnicalCalculationError } from './levels.js';
import type { TechnicalLevel } from './levels.js';
import { selectLevels, evaluateTechnicalRule, describeChannel } from './rules.js';
import type { TechnicalSelection, TechnicalRule, HorizontalChannel } from './rules.js';

export const TECHNICAL_VERSION = '1.0.0';
export interface TechnicalAnalysis {
  result: CoreResultDTO;
  pivots: Pivot[];
  levels: TechnicalLevel[];
  selection: TechnicalSelection;
  channel: Availability<HorizontalChannel>;
  rule: TechnicalRule | null;
  issues: InputIssue[];
}

/** Pure snapshot analysis. Local levels remain outside the strict shared DTO. */
export function analyzeTechnical(context: CoreEvaluationContext): TechnicalAnalysis {
  const input = validateTechnicalInput(context);
  const {identity, policy, history, quote, bars, strike} = input;
  const issues = [...input.issues];
  let pivots: Pivot[] = [], levels: TechnicalLevel[] = [];
  let selection: TechnicalSelection = {support: null, resistance: null};
  let channel: Availability<HorizontalChannel> = unavailable('DEPENDENCY_UNAVAILABLE');
  let rule: TechnicalRule | null = null;
  try {
    // Retain partial computable observations, but completeness controls the DTO.
    if (policy && bars && bars.length >= policy.pivotLeft + policy.pivotRight + 1) {
      pivots = detectPivots(bars, policy);
      levels = buildLevels(pivots, bars, policy);
      if (quote) {
        selection = selectLevels(levels, quote.spot);
        channel = describeChannel(selection, quote.spot);
        if (identity.strategy === 'CASH_SECURED_PUT' ? strike !== undefined : policy.ccMaxDistanceFraction !== undefined)
          rule = evaluateTechnicalRule(identity.strategy, quote.spot, strike, policy.ccMaxDistanceFraction, selection);
      }
    }
  } catch (error) {
    if (!(error instanceof TechnicalCalculationError)) throw error;
    issues.push({path: error.path, code: 'INVALID_DATA', message: error.message});
  }
  const evidence: CoreEvidence[] = [];
  const add = (metric: string, value: unknown, threshold: number | string, interpretation: string, outcome?: CoreEvidenceOutcome) => {
    evidence.push({
      metric: `TEC.${metric}`,
      observedValue: value === undefined ? 'NOT_PROVIDED'
        : typeof value === 'number' || typeof value === 'string' ? value : JSON.stringify(value),
      thresholdValue: threshold,
      interpretation,
      ...(outcome !== undefined ? { outcome } : {}),
    });
  };
  const ageOutcome = (age: number | undefined, limit: number | undefined): CoreEvidenceOutcome =>
    age === undefined || limit === undefined || !Number.isFinite(age) || age < 0
      ? 'UNAVAILABLE'
      : age > limit ? 'FAIL' : 'PASS';
  add('inputId', input.inputId, 'explicit', 'Snapshot identity');
  add('contractRef', input.contractRef ?? 'NOT_APPLICABLE', 'optional', 'Caller reference; no invented OCC identifier');
  add('currency', input.currency, 'USD', 'All prices USD per share');
  add('identity', {symbol: identity.symbol, strategy: identity.strategy, timeframe: identity.timeframe,
    asOf: identity.asOf, evaluatedAt: identity.evaluatedAt}, 'C00', 'Explicit historical cutoff');
  add('policy', policy, 'explicit/versioned', 'Caller parameters, no production defaults');
  add('history', history ? {seriesId: history.seriesId, symbol: history.symbol, timeframe: history.timeframe,
    source: history.source, priceAdjustment: history.priceAdjustment, historicalRange: history.historicalRange,
    eligibleBars: bars?.length, lastClosedAt: bars?.at(-1)?.closedAt} : undefined, 'homogeneous/closed', 'Declared source; excluded future bars are not evidence');
  add('quote', quote, 'explicit/fresh', 'Spot is never substituted with last close');
  add('historyAgeSeconds', input.historyAgeSeconds, policy?.maxHistoryAgeSeconds ?? 'NOT_PROVIDED', 'Age at asOf; equality accepted',
    ageOutcome(input.historyAgeSeconds, policy?.maxHistoryAgeSeconds));
  add('quoteAgeSeconds', input.quoteAgeSeconds, policy?.maxQuoteAgeSeconds ?? 'NOT_PROVIDED', 'Age at asOf; equality accepted',
    ageOutcome(input.quoteAgeSeconds, policy?.maxQuoteAgeSeconds));
  add('pivots', pivots, 'strict L/R extrema', 'Origin and confirmation are separate');
  levels.forEach((level, i) => add(`level.${i}`, level, 'two current separated tests', 'Reconstructed at cutoff; availableAt prevents retroprojection'));
  add('selection', {support: selection.support?.price ?? null, resistance: selection.resistance?.price ?? null}, 'nearest valid side', 'Only validated levels on the correct side of spot');
  add('channel', channel, 'descriptive only', 'No additional strategy vote; absence is not applicable');
  if (rule) add(`rule.${rule.code}`, rule.observed, rule.threshold, rule.passed ? 'PASS' : 'FAIL', rule.passed ? 'PASS' : 'FAIL');
  for (const [i, issue] of issues.entries()) add(`issue.${i}`, issue.code, issue.path, issue.message);
  const status = issues.length ? 'UNAVAILABLE' : rule?.passed ? 'PASS' : 'FAIL';
  const result = CoreResultDTOSchema.parse({
    coreId: 'TECNICO', version: TECHNICAL_VERSION, symbol: identity.symbol, strategy: identity.strategy,
    timeframe: identity.timeframe, asOf: identity.asOf, evaluatedAt: identity.evaluatedAt,
    source: 'LocalEngine', freshnessSeconds: (Date.parse(identity.evaluatedAt) - Date.parse(identity.asOf)) / 1000,
    status, score: status === 'PASS' ? 1 : 0, confidence: status === 'UNAVAILABLE' ? 0 : 1,
    signal: status === 'PASS' ? 'SELL' : 'NONE',
    explanation: status === 'UNAVAILABLE' ? 'Required technical data unavailable; partial evidence is not a complete evaluation.'
      : status === 'PASS' ? 'Complete technical rule satisfied; SELL is an analytical option signal.' : 'Complete technical analysis does not satisfy the strategy rule.',
    limitations: [
      'Confidence measures validated local completeness, not source authenticity, probability of profit or predictive accuracy.',
      'freshnessSeconds measures evaluatedAt-asOf; actual history/quote ages are separate evidence.',
      'Levels are reconstructed at the requested cutoff. Recompute every prefix for historical signals; never retroproject final prices.',
      'Horizontal channel is descriptive. No capital, collateral, Delta, DTE, premium, broker or order validation.',
      'Local plugin only: central registration, C02 adaptation, confluence filtering and PWA integration are separate.',
      ...issues.map(x => `${x.path}: ${x.code}`),
    ], evidence,
  });
  return {result, pivots, levels, selection, channel, rule, issues};
}
export function evaluateTechnical(context: CoreEvaluationContext): CoreResultDTO { return analyzeTechnical(context).result; }
