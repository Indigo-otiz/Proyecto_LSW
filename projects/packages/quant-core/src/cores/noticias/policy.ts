import type { CoreSignal, CoreStatus, CoreStrategy } from '@sixseven/contracts';
import type { EarningsClassification } from './earnings.js';

/** Política D06 aceptada por el responsable el 2026-11-08; decisión de C06, no requisito docente. */
export const NOTICIAS_POLICY = 'noticias-policy/1';
export const SENTIMENT_PASS_THRESHOLD = -0.2;
export const CC_ASSIGNMENT_WARNING_THRESHOLD = 0.6;
/** En CSP, todo sentimiento negativo (S < 0) se advierte como riesgo de asignación, aunque supere el umbral de PASS. */
export const CSP_ASSIGNMENT_WARNING_THRESHOLD = 0;
export const FULL_CONFIDENCE_ARTICLES = 10;

export type PolicyRule =
  | 'EARNINGS_UNCERTIFIABLE'
  | 'EARNINGS_IN_WINDOW'
  | 'ALL_SOURCES_UNAVAILABLE'
  | 'STALE_DATA'
  | 'SENTIMENT_PASS'
  | 'SENTIMENT_FAIL';

export interface PolicyInput {
  readonly strategy: CoreStrategy;
  readonly earnings: EarningsClassification;
  readonly sourcesOk: number;
  readonly sourcesConsulted: number;
  readonly dataAgeSeconds: number;
  readonly freshnessLimitSeconds: number;
  readonly uniqueArticles: number;
  readonly sentiment: number;
}

export interface PolicyDecision {
  readonly rule: PolicyRule;
  readonly status: CoreStatus;
  readonly signal: CoreSignal;
  readonly score: number;
  readonly confidence: number;
  readonly ccAssignmentWarning: boolean;
  /** CSP con sentimiento negativo: riesgo de asignación a un strike superior al mercado (D06). */
  readonly cspAssignmentWarning: boolean;
}

/** Completitud de datos, nunca probabilidad: min(1, n/10) × fuentes OK / fuentes consultadas. */
export function completeness(uniqueArticles: number, sourcesOk: number, sourcesConsulted: number): number {
  if (sourcesConsulted <= 0) return 0;
  return Math.min(1, uniqueArticles / FULL_CONFIDENCE_ARTICLES) * (sourcesOk / sourcesConsulted);
}

/** Tabla D06: se aplica la primera fila que corresponda. */
export function decide(input: PolicyInput): PolicyDecision {
  const none = { signal: 'NONE' as const, score: 0, confidence: 0, ccAssignmentWarning: false, cspAssignmentWarning: false };
  if (input.earnings === 'UNCERTIFIABLE') return { ...none, rule: 'EARNINGS_UNCERTIFIABLE', status: 'UNAVAILABLE' };
  const confidence = completeness(input.uniqueArticles, input.sourcesOk, input.sourcesConsulted);
  if (input.earnings === 'IN_WINDOW') {
    return { rule: 'EARNINGS_IN_WINDOW', status: 'FAIL', signal: 'HOLD', score: 0, confidence, ccAssignmentWarning: false, cspAssignmentWarning: false };
  }
  if (input.sourcesOk === 0) return { ...none, rule: 'ALL_SOURCES_UNAVAILABLE', status: 'UNAVAILABLE' };
  if (input.dataAgeSeconds > input.freshnessLimitSeconds) return { ...none, rule: 'STALE_DATA', status: 'DEGRADED' };

  const score = (input.sentiment + 1) / 2;
  const ccAssignmentWarning = input.strategy === 'COVERED_CALL' && input.sentiment > CC_ASSIGNMENT_WARNING_THRESHOLD;
  const cspAssignmentWarning = input.strategy === 'CASH_SECURED_PUT' && input.sentiment < CSP_ASSIGNMENT_WARNING_THRESHOLD;
  if (input.sentiment >= SENTIMENT_PASS_THRESHOLD) {
    return { rule: 'SENTIMENT_PASS', status: 'PASS', signal: 'SELL', score, confidence, ccAssignmentWarning, cspAssignmentWarning };
  }
  return { rule: 'SENTIMENT_FAIL', status: 'FAIL', signal: 'HOLD', score, confidence, ccAssignmentWarning, cspAssignmentWarning };
}
