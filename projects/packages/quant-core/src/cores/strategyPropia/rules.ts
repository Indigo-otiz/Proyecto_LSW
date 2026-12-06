import type { CoreEvidence } from '@sixseven/contracts';
import { STRATEGY_PROPIA_DEFAULT_BANDS, type InputIssue, type ValidatedStrategyInput } from './input.js';

export interface RuleCheck extends CoreEvidence {
  outcome: 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'NOT_APPLICABLE';
}

export interface PremiumMetrics {
  grossPremium: number;
  netPremium: number;
  referenceCapital: number;
  periodReturn: number | undefined;
  annualizedReturn: number | undefined;
  monthlyEquivalent: number | undefined;
}

/**
 * p is USD per underlying unit, units = contracts * multiplier, fees total USD.
 * STRIKE_NOTIONAL is a reference denominator, not the actual investment in CC.
 * No financial rounding or epsilon is applied before a threshold comparison.
 */
export function calculatePremiumMetrics(
  premiumPerUnit: number, strike: number, units: number, totalFees: number, dte: number,
): PremiumMetrics | undefined {
  const grossPremium = premiumPerUnit * units;
  const netPremium = grossPremium - totalFees;
  const referenceCapital = strike * units;
  if (![grossPremium, netPremium, referenceCapital].every(Number.isFinite) || referenceCapital <= 0) return undefined;
  const periodReturn = dte > 0 ? netPremium / referenceCapital : undefined;
  const annualizedReturn = periodReturn === undefined ? undefined : periodReturn * 365 / dte;
  const monthlyEquivalent = annualizedReturn === undefined ? undefined : annualizedReturn / 12;
  if ([periodReturn, annualizedReturn, monthlyEquivalent].some(value => value !== undefined && !Number.isFinite(value))) return undefined;
  return { grossPremium, netPremium, referenceCapital, periodReturn, annualizedReturn, monthlyEquivalent };
}

/** Evaluate independent rules over validated data, retaining failures even if another input is absent. */
export function evaluateStrategyRules(input: ValidatedStrategyInput) {
  const checks: RuleCheck[] = [];
  /** Informative evidence outside the [EP-11] aggregation; it carries no `outcome` ([COR-05]). */
  const operational: CoreEvidence[] = [];
  const issues: InputIssue[] = [...input.issues];
  const isCc = input.identity.strategy === 'COVERED_CALL';
  const { market, units, dte } = input;

  function rule(
    metric: string, observed: number | string | boolean | undefined,
    threshold: number | string, passes: boolean | undefined, notApplicable = false,
  ): void {
    const outcome = notApplicable ? 'NOT_APPLICABLE' : passes === undefined ? 'UNAVAILABLE' : passes ? 'PASS' : 'FAIL';
    checks.push({
      metric,
      observedValue: observed === undefined ? (notApplicable ? 'NOT_APPLICABLE' : 'NOT_PROVIDED') : typeof observed === 'boolean' ? String(observed) : observed,
      thresholdValue: threshold,
      interpretation: outcome,
      outcome,
    });
  }

  // Bands: the policy value when supplied, otherwise the original constants. With the defaults the evidence text is unchanged.
  const defaults = STRATEGY_PROPIA_DEFAULT_BANDS;
  const dteMin = input.policy?.dteMin ?? defaults.dteMin, dteMax = input.policy?.dteMax ?? defaults.dteMax;
  const deltaMin = input.policy?.deltaMin ?? defaults.deltaMin, deltaMax = input.policy?.deltaMax ?? defaults.deltaMax;
  const dteIsDefault = dteMin === defaults.dteMin && dteMax === defaults.dteMax;
  const deltaIsDefault = deltaMin === defaults.deltaMin && deltaMax === defaults.deltaMax;
  rule('EP-04.dte', dte, dteIsDefault ? '[30,45] calendar UTC days' : `[${dteMin},${dteMax}] calendar UTC days`,
    dte === undefined ? undefined : dte >= dteMin && dte <= dteMax);
  // Delta is a magnitude in the policy; a CALL (long delta > 0) uses [min,max] and a PUT (long delta < 0) uses [-max,-min].
  rule('EP-05.deltaUnitLong', market?.deltaUnitLong,
    deltaIsDefault ? (isCc ? '[0.20,0.35]' : '[-0.35,-0.20]') : (isCc ? `[${deltaMin},${deltaMax}]` : `[${-deltaMax},${-deltaMin}]`),
    market ? (isCc ? market.deltaUnitLong >= deltaMin && market.deltaUnitLong <= deltaMax : market.deltaUnitLong >= -deltaMax && market.deltaUnitLong <= -deltaMin) : undefined);
  rule('EP-06.otm', market?.strike, market ? `${isCc ? '>' : '<'} spot ${market.spot}` : 'strike relative to spot',
    market ? (isCc ? market.strike > market.spot : market.strike < market.spot) : undefined);

  let metrics: PremiumMetrics | undefined;
  if (market && units !== undefined && input.totalFees !== undefined && dte !== undefined) {
    metrics = calculatePremiumMetrics(market.marketPremiumPerUnit, market.strike, units, input.totalFees, dte);
    if (!metrics) issues.push({ path: 'premiumMetrics', code: 'INVALID_DATA', message: 'Non-finite financial calculation or invalid reference capital' });
  }
  rule('EP-08.netPremium', metrics?.netPremium, '> 0 USD total', metrics ? metrics.netPremium > 0 : undefined);
  const minReturn = isCc ? 0.18 : input.policy?.cspMinAnnualizedReturn;
  const expired = dte !== undefined && dte <= 0;
  rule('EP-09.annualizedReturn', metrics?.annualizedReturn, minReturn ?? 'APPROVED_CSP_THRESHOLD_REQUIRED',
    metrics?.annualizedReturn !== undefined && minReturn !== undefined ? metrics.annualizedReturn >= minReturn : undefined, expired);

  if (isCc) {
    // EP-17: free shares and average cost are independent; a missing cost never hides the share coverage verdict.
    const cost = input.averageCostPerShare;
    rule('EP-06.costProtection', market?.strike,
      cost !== undefined ? `>= averageCostPerShare ${cost}` : 'averageCostPerShare required',
      market && cost !== undefined ? market.strike >= cost : undefined);
    rule('EP-07.availableShares', input.availableShares, units ?? 'quantity * multiplier required',
      input.availableShares !== undefined && units !== undefined ? input.availableShares >= units : undefined);
    rule('EP-10.trend', input.ccTechnical?.trend, 'NEUTRAL or SLIGHTLY_BULLISH',
      input.ccTechnical ? input.ccTechnical.trend === 'NEUTRAL' || input.ccTechnical.trend === 'SLIGHTLY_BULLISH' : undefined);
  } else {
    // Cash is already net of other reservations. Expected premium does not fund collateral.
    const cash = input.availableCash;
    rule('EP-07.availableCash', cash, metrics?.referenceCapital ?? 'strike * quantity * multiplier required',
      cash !== undefined && metrics ? cash >= metrics.referenceCapital : undefined);
    // [EP-10]/[EP-16]: the assignment acceptance is given when the order is confirmed, never in the analysis.
    // It is reported as received (value or read cause) and never becomes a PASS, FAIL or UNAVAILABLE rule.
    operational.push({
      metric: 'EP-10.willingToOwn',
      observedValue: input.willingToOwn !== undefined ? String(input.willingToOwn) : input.acceptanceIssues[0]?.code ?? 'NOT_PROVIDED',
      thresholdValue: 'ORDER_CONFIRMATION',
      interpretation: 'Condición de confirmación de la orden: la aceptación de asignación se otorga en la Mesa de Órdenes y no participa en el resultado del análisis [EP-11].',
    });
    rule('EP-10.eligibleToOwn', input.fundamental?.eligibleToOwn, 'true', input.fundamental?.eligibleToOwn);
    rule('EP-10.supportTestCount', input.cspSupportAbsent?.supportAssessment ?? input.cspTechnical?.supportTestCount, '>= 2',
      input.cspSupportAbsent ? false : input.cspTechnical ? input.cspTechnical.supportTestCount >= 2 : undefined);
    rule('EP-10.majorSupport', input.cspSupportAbsent?.supportAssessment ?? input.cspTechnical?.majorSupport,
      market ? `> strike ${market.strike}` : 'support > strike',
      input.cspSupportAbsent ? false : input.cspTechnical && market ? input.cspTechnical.majorSupport > market.strike : undefined);
  }
  return { checks, operational, issues, metrics };
}

export type StrategyRuleEvaluation = ReturnType<typeof evaluateStrategyRules>;
