import type { CoreEvidence, CoreStrategy } from '@sixseven/contracts';
import type { InstitutionalPolicy, StrikeOiData } from './input.js';

export type RuleOutcome = 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'NOT_APPLICABLE';
export interface RuleCheck extends CoreEvidence {
  outcome: RuleOutcome;
}
export interface Rule {
  id: string;
  checks: RuleCheck[];
  outcome: Exclude<RuleOutcome, 'NOT_APPLICABLE'>;
}

/** Technical score convention of C05, not an approved financial parameter; subject to future review: FAIL stays within [0.0, 0.49]. */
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

export type PcrResult =
  | { kind: 'VALUE'; value: number }
  | { kind: 'ZERO_CALL' } // calls = 0 with puts > 0: undefined ratio, never Infinity
  | { kind: 'ZERO_BOTH' }; // 0/0: insufficient data

/** Put/Call ratio with explicit zero-denominator handling. Returns a finite number or a tagged state. */
export function computePcr(puts: number, calls: number): PcrResult {
  if (calls === 0) return puts === 0 ? { kind: 'ZERO_BOTH' } : { kind: 'ZERO_CALL' };
  return { kind: 'VALUE', value: puts / calls };
}

interface PcrLabels {
  metric: string;
  zeroCode: string;
  insufficientCode: string;
  zeroInterpretation: string;
  insufficientInterpretation: string;
  valueInterpretation: string;
}

const VOLUME_LABELS: PcrLabels = {
  metric: 'PCR_VOLUME',
  zeroCode: 'ZERO_CALL_VOLUME',
  insufficientCode: 'INSUFFICIENT_OPTION_VOLUME',
  zeroInterpretation: 'Volumen de calls nulo con presencia de puts; sesgo bajista extremo sin soporte en llamadas',
  insufficientInterpretation: 'Sin volumen de puts ni de calls; datos insuficientes para calcular el PCR',
  valueInterpretation: 'Put/Call Ratio de volumen',
};
const OI_LABELS: PcrLabels = {
  metric: 'PCR_OPEN_INTEREST',
  zeroCode: 'ZERO_CALL_OI',
  insufficientCode: 'INSUFFICIENT_OPEN_INTEREST',
  zeroInterpretation:
    'Interés abierto en calls nulo con presencia de puts; sesgo bajista extremo en posicionamiento estructural sin soporte en llamadas',
  insufficientInterpretation: 'Sin Open Interest de puts ni de calls; datos insuficientes para calcular el PCR',
  valueInterpretation: 'Put/Call Ratio de Open Interest (informativo)',
};

function pcrRule(id: string, labels: PcrLabels, pcr: PcrResult, threshold: number | undefined): Rule {
  const thresholdValue = threshold ?? 'EXPLICIT_APPROVED_POLICY_REQUIRED';
  if (pcr.kind === 'ZERO_BOTH') {
    return combine(id, [
      { metric: labels.metric, observedValue: labels.insufficientCode, thresholdValue, interpretation: labels.insufficientInterpretation, outcome: 'UNAVAILABLE' },
    ]);
  }
  if (pcr.kind === 'ZERO_CALL') {
    return combine(id, [
      { metric: labels.metric, observedValue: labels.zeroCode, thresholdValue, interpretation: labels.zeroInterpretation, outcome: 'FAIL' },
    ]);
  }
  return combine(id, [
    { metric: labels.metric, observedValue: pcr.value, thresholdValue, interpretation: labels.valueInterpretation, outcome: 'NOT_APPLICABLE' },
  ]);
}

/** INS-02: safe PCR by volume. The threshold is applied by the CSP positioning rule (INS-05). */
export function pcrVolumeRule(pcr: PcrResult, policy?: InstitutionalPolicy): Rule {
  return pcrRule('INS-02.volume', VOLUME_LABELS, pcr, policy?.maxPcrCsp);
}

/** INS-02: safe PCR by Open Interest; informative except for the zero-denominator cases. */
export function pcrOpenInterestRule(pcr: PcrResult, policy?: InstitutionalPolicy): Rule {
  return pcrRule('INS-02.openInterest', OI_LABELS, pcr, policy?.maxPcrOi);
}

export interface UnusualVolumeResult {
  rule: Rule;
  ratio: number;
  alert: boolean;
}

/** INS-04: unusual volume is an analytical alert in evidence; it does not change PASS/FAIL. */
export function unusualVolumeRule(
  currentTotalVolume: number,
  avgDailyVolume20D: number,
  policy?: InstitutionalPolicy,
): UnusualVolumeResult {
  const ratio = currentTotalVolume / avgDailyVolume20D;
  const threshold = policy?.unusualVolumeThreshold;
  if (threshold === undefined) {
    // La razón sí se calcula y se informa; sin umbral aprobado no se emite alerta y la regla queda UNAVAILABLE.
    const pending: RuleCheck = { ...policyRequired('INS-04.unusualVolumeRatio'), observedValue: ratio, interpretation: 'Razón calculada; no se suministró un umbral aprobado, por lo que no se emite alerta' };
    return { rule: combine('INS-04', [pending]), ratio, alert: false };
  }
  const alert = ratio >= threshold;
  return {
    rule: combine('INS-04', [
      {
        metric: 'INS-04.unusualVolumeRatio',
        observedValue: ratio,
        thresholdValue: threshold,
        interpretation: alert
          ? 'Alerta analítica: volumen de opciones inusual frente a la media sobre las sesiones declaradas en INS-11.sessionCoverage'
          : 'Volumen de opciones en rango normal',
        outcome: 'PASS',
      },
    ]),
    ratio,
    alert,
  };
}

export interface PositioningParams {
  strategy: CoreStrategy;
  spotPrice: number;
  selectedStrike: number;
  maxPainStrike: number;
  pcrVolume: PcrResult;
  strikes: readonly StrikeOiData[];
  callOpenInterest: number;
  policy?: InstitutionalPolicy | undefined;
}

/** INS-05: strike positioning against Max Pain, PCR (CSP) and Call OI barriers (CC). */
export function positioningRule(params: PositioningParams): Rule {
  const { strategy, spotPrice, selectedStrike, maxPainStrike, pcrVolume, strikes, callOpenInterest, policy } = params;
  const checks: RuleCheck[] = [];
  if (strategy === 'CASH_SECURED_PUT') {
    const protectedStrike = selectedStrike <= maxPainStrike;
    checks.push({
      metric: 'INS-05.selectedStrikeVsMaxPain',
      observedValue: selectedStrike,
      thresholdValue: `<= ${maxPainStrike}`,
      interpretation: protectedStrike ? 'Strike de la put en o bajo Max Pain' : 'Strike de la put sobre Max Pain: zona desfavorable',
      outcome: protectedStrike ? 'PASS' : 'FAIL',
    });
    const max = policy?.maxPcrCsp;
    if (pcrVolume.kind === 'ZERO_BOTH') {
      checks.push({
        metric: 'INS-05.pcrVolume', observedValue: 'INSUFFICIENT_OPTION_VOLUME', thresholdValue: max ?? 'EXPLICIT_APPROVED_POLICY_REQUIRED',
        interpretation: 'PCR de volumen no calculable', outcome: 'UNAVAILABLE',
      });
    } else if (pcrVolume.kind === 'ZERO_CALL') {
      checks.push({
        metric: 'INS-05.pcrVolume', observedValue: 'ZERO_CALL_VOLUME', thresholdValue: max ?? 'EXPLICIT_APPROVED_POLICY_REQUIRED',
        interpretation: 'PCR indefinido por volumen de calls nulo: no cumple el umbral', outcome: 'FAIL',
      });
    } else if (max === undefined) {
      checks.push(policyRequired('INS-05.pcrVolume'));
    } else {
      checks.push({
        metric: 'INS-05.pcrVolume', observedValue: pcrVolume.value, thresholdValue: `<= ${max}`,
        interpretation: pcrVolume.value <= max ? 'PCR de volumen dentro del umbral aprobado' : 'PCR de volumen excede el umbral aprobado',
        outcome: pcrVolume.value <= max ? 'PASS' : 'FAIL',
      });
    }
    return combine('INS-05', checks);
  }

  if (selectedStrike >= maxPainStrike) {
    checks.push({
      metric: 'INS-05.selectedStrikeVsMaxPain', observedValue: selectedStrike, thresholdValue: `>= ${maxPainStrike}`,
      interpretation: 'Strike de la call en o sobre Max Pain', outcome: 'PASS',
    });
    return combine('INS-05', checks);
  }
  const fraction = policy?.minCallOiConcentrationFraction;
  if (fraction === undefined) {
    checks.push(policyRequired('INS-05.callOiBarrier'));
    return combine('INS-05', checks);
  }
  const inRange = strikes
    .filter(item => item.strike > spotPrice && item.strike <= selectedStrike)
    .map(item => ({ strike: item.strike, concentration: callOpenInterest > 0 ? item.callOi / callOpenInterest : 0 }));
  // Highest observed concentration (ties: lower strike). The decision is unchanged: a barrier exists iff it reaches the threshold.
  const strongest = inRange.reduce<{ strike: number; concentration: number } | undefined>(
    (best, item) =>
      best === undefined ||
      item.concentration > best.concentration ||
      (item.concentration === best.concentration && item.strike < best.strike)
        ? item
        : best,
    undefined,
  );
  const hasBarrier = strongest !== undefined && strongest.concentration >= fraction;
  const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
  checks.push({
    metric: 'INS-05.selectedStrikeVsMaxPain', observedValue: selectedStrike, thresholdValue: `>= ${maxPainStrike}`,
    interpretation: 'Strike de la call bajo Max Pain: requiere barrera de Call OI', outcome: hasBarrier ? 'PASS' : 'FAIL',
  });
  checks.push({
    metric: 'INS-05.callOiBarrierConcentration',
    observedValue: strongest ? strongest.concentration : 0,
    thresholdValue: fraction,
    interpretation: hasBarrier
      ? `Barrera de Call OI en el strike ${strongest.strike} (${percent(strongest.concentration)} del total) entre spot ${spotPrice} y strike seleccionado ${selectedStrike}`
      : strongest
        ? `Sin barrera suficiente: la mayor concentración observada es ${percent(strongest.concentration)} en el strike ${strongest.strike}, inferior al umbral ${percent(fraction)}`
        : `Sin barrera: no hay strikes listados entre spot ${spotPrice} y strike seleccionado ${selectedStrike}`,
    outcome: 'NOT_APPLICABLE',
  });
  return combine('INS-05', checks);
}
