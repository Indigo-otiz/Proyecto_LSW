import type { CoreEvidence, CoreStrategy } from '@sixseven/contracts';
import type { FundamentalMetrics, FundamentalPolicy } from './input.js';

export type RuleOutcome = 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'NOT_APPLICABLE';
export interface RuleCheck extends CoreEvidence {
  outcome: RuleOutcome;
}
export interface Rule {
  id: string;
  checks: RuleCheck[];
  outcome: Exclude<RuleOutcome, 'NOT_APPLICABLE'>;
}
export type LiquidityZone = 1 | 2 | 3;

/**
 * Technical score conventions of C05 (ratified by the owner on VERIFY). They are NOT approved financial
 * parameters and remain subject to future review: PASS stays within [0.70, 1.0], FAIL within [0.0, 0.49].
 */
export const CC_DEBT_EXCEPTION_SCORE_CAP = 0.85;
export const CC_LIQUIDITY_EXCEPTION_SCORE = 0.7;
export const FAIL_SCORE_CEILING = 0.49;

const POLICY_REQUIRED = {
  thresholdValue: 'EXPLICIT_APPROVED_POLICY_REQUIRED',
  observedValue: 'NO_POLICY_SUPPLIED',
  interpretation: 'No se suministró una política explícita aprobada para este umbral',
} as const;

export function policyRequired(metric: string): RuleCheck {
  return { metric, ...POLICY_REQUIRED, outcome: 'UNAVAILABLE' };
}

function combine(id: string, checks: RuleCheck[]): Rule {
  const outcome = checks.some(c => c.outcome === 'UNAVAILABLE')
    ? 'UNAVAILABLE'
    : checks.some(c => c.outcome === 'FAIL')
      ? 'FAIL'
      : 'PASS';
  return { id, checks, outcome };
}

/** FND-02: strictly positive EPS and operating margin. No policy threshold is involved. */
export function profitabilityRule(metrics: FundamentalMetrics): Rule {
  return combine('FND-02', [
    {
      metric: 'FND-02.eps',
      observedValue: metrics.eps,
      thresholdValue: '> 0',
      interpretation: metrics.eps > 0 ? 'EPS positivo' : 'EPS nulo o negativo: deterioro de desempeño',
      outcome: metrics.eps > 0 ? 'PASS' : 'FAIL',
    },
    {
      metric: 'FND-02.operatingMargin',
      observedValue: metrics.operatingMargin,
      thresholdValue: '> 0',
      interpretation: metrics.operatingMargin > 0 ? 'Margen operativo positivo' : 'Margen operativo nulo o negativo',
      outcome: metrics.operatingMargin > 0 ? 'PASS' : 'FAIL',
    },
  ]);
}

export interface SolvencyResult extends Rule {
  exceptionApplied: boolean;
}

/** FND-03: D/E ceiling; the Covered Call exception is opt-in via policy and never applies to CSP. */
export function solvencyRule(
  strategy: CoreStrategy,
  metrics: FundamentalMetrics,
  policy?: FundamentalPolicy,
): SolvencyResult {
  const metric = 'FND-03.debtToEquity';
  const de = metrics.debtToEquity;
  const max = policy?.maxDebtToEquity;
  let check: RuleCheck;
  let exceptionApplied = false;
  if (max === undefined) {
    check = policyRequired(metric);
  } else if (de <= max) {
    check = {
      metric, observedValue: de, thresholdValue: `<= ${max}`,
      interpretation: 'Apalancamiento dentro del umbral aprobado', outcome: 'PASS',
    };
  } else if (strategy === 'CASH_SECURED_PUT') {
    check = {
      metric, observedValue: de, thresholdValue: `<= ${max}`,
      interpretation: 'D/E excede el umbral; CSP no admite excepciones', outcome: 'FAIL',
    };
  } else {
    const ccMax = policy?.ccMaxDebtToEquity;
    const ccMargin = policy?.ccMinOperatingMargin;
    const conditions = `<= ${ccMax} con margen operativo >= ${ccMargin} y EPS > 0`;
    if (ccMax === undefined && ccMargin === undefined) {
      check = {
        metric, observedValue: de, thresholdValue: `<= ${max}`,
        interpretation: 'D/E excede el umbral y no se suministró excepción CC; aplica la regla general',
        outcome: 'FAIL',
      };
    } else if (ccMax === undefined || ccMargin === undefined) {
      check = policyRequired('FND-03.ccDebtException');
    } else if (de <= ccMax && metrics.eps > 0 && metrics.operatingMargin >= ccMargin) {
      exceptionApplied = true;
      check = {
        metric, observedValue: de, thresholdValue: conditions,
        interpretation: 'Excepción de política CC aplicada; penaliza el score', outcome: 'PASS',
      };
    } else {
      check = {
        metric, observedValue: de, thresholdValue: conditions,
        interpretation: 'D/E excede el umbral y no se cumplen las condiciones de la excepción CC', outcome: 'FAIL',
      };
    }
  }
  return { ...combine('FND-03', [check]), exceptionApplied };
}

export interface LiquidityResult extends Rule {
  zone?: LiquidityZone;
  veto: boolean;
  exceptionApplied: boolean;
  warnings: string[];
}

/** FND-04: three liquidity zones. Zone 3 is the strict insolvency veto; zero ratios are valid inputs. */
export function liquidityRule(
  strategy: CoreStrategy,
  metrics: FundamentalMetrics,
  policy?: FundamentalPolicy,
): LiquidityResult {
  const required = ['minCurrentRatio', 'minQuickRatio', 'vetoCurrentRatio', 'vetoQuickRatio'] as const;
  const missing = required.filter(name => policy?.[name] === undefined);
  const checks: RuleCheck[] = [
    {
      metric: 'FND-04.currentRatio', observedValue: metrics.currentRatio, thresholdValue: 'zone thresholds',
      interpretation: 'Activos circulantes / pasivos circulantes', outcome: 'NOT_APPLICABLE',
    },
    {
      metric: 'FND-04.quickRatio', observedValue: metrics.quickRatio, thresholdValue: 'zone thresholds',
      interpretation: 'Razón ácida', outcome: 'NOT_APPLICABLE',
    },
  ];
  if (missing.length > 0 || policy === undefined) {
    for (const name of missing) checks.push(policyRequired(`FND-04.policy.${name}`));
    return { ...combine('FND-04', checks), veto: false, exceptionApplied: false, warnings: [] };
  }
  const minCurrent = policy.minCurrentRatio as number;
  const minQuick = policy.minQuickRatio as number;
  const vetoCurrent = policy.vetoCurrentRatio as number;
  const vetoQuick = policy.vetoQuickRatio as number;
  const zone: LiquidityZone =
    metrics.currentRatio < vetoCurrent || metrics.quickRatio < vetoQuick
      ? 3
      : metrics.currentRatio >= minCurrent && metrics.quickRatio >= minQuick
        ? 1
        : 2;
  const thresholdValue =
    `zona 1: current >= ${minCurrent} y quick >= ${minQuick}; zona 3: current < ${vetoCurrent} o quick < ${vetoQuick}`;
  const warnings: string[] = [];
  let outcome: RuleOutcome;
  let interpretation: string;
  let exceptionApplied = false;
  if (zone === 3) {
    outcome = 'FAIL';
    interpretation = 'Zona 3: liquidez crítica; filtro estricto de insolvencia activado (veto)';
    warnings.push(
      'Advertencia de liquidez crítica (Zona 3): se activó el filtro estricto de insolvencia y el resultado es FAIL con score 0.0.',
    );
  } else if (zone === 1) {
    outcome = 'PASS';
    interpretation = 'Zona 1: liquidez saludable';
  } else if (strategy === 'CASH_SECURED_PUT') {
    outcome = 'FAIL';
    interpretation = 'Zona 2: liquidez de precaución; CSP no compromete colateral con liquidez frágil';
  } else {
    const margin = policy.ccLiquidityMinOperatingMargin;
    if (margin !== undefined && metrics.eps > 0 && metrics.operatingMargin >= margin) {
      outcome = 'PASS';
      exceptionApplied = true;
      interpretation = `Zona 2: liquidez ajustada compensada por margen operativo >= ${margin} y EPS positivo`;
      warnings.push(
        'Advertencia de liquidez ajustada (Zona 2): CC aprobado únicamente por la generación de caja del margen operativo.',
      );
    } else {
      outcome = 'FAIL';
      interpretation =
        margin === undefined
          ? 'Zona 2: no se suministró margen compensatorio para CC; aplica la regla general'
          : 'Zona 2: el margen operativo o el EPS no compensan la liquidez ajustada';
    }
  }
  checks.push({ metric: 'FND-04.liquidityZone', observedValue: zone, thresholdValue, interpretation, outcome });
  return { ...combine('FND-04', checks), zone, veto: zone === 3, exceptionApplied, warnings };
}

/**
 * Independent rules; none can override another. A conditional exception only
 * changes its own rule's outcome, so an EPS <= 0 or a Zone 3 veto still FAILs.
 */
export function evaluateFundamentalRules(strategy: CoreStrategy, metrics: FundamentalMetrics, policy?: FundamentalPolicy) {
  const profitability = profitabilityRule(metrics);
  const solvency = solvencyRule(strategy, metrics, policy);
  const liquidity = liquidityRule(strategy, metrics, policy);
  return { rules: [profitability, solvency, liquidity] as const, solvency, liquidity };
}
