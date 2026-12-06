import { CoreResultDTOSchema, type CoreEvaluationContext, type CoreEvidence, type CoreResultDTO } from '@sixseven/contracts';
import { validateStrategyInput } from './input.js';
import { evaluateStrategyRules } from './rules.js';

/**
 * 1.1.0: EP-16/EP-17 independent declaration (CSP) and cost basis (CC) observations.
 * 1.2.0: the CSP assignment acceptance is an order-confirmation condition outside the [EP-11] aggregation.
 * 1.3.0: a demonstrated failure is conclusive when the only missing evidence is the independent account/portfolio
 *        evidence (cash, free shares, cost basis); the missing evidence is still reported, never hidden.
 */
export const STRATEGY_PROPIA_VERSION = '1.3.0';

/** Rules fed only by the account/portfolio observation (independent of market, technical, fundamental and policy). */
const PORTFOLIO_RULES: ReadonlySet<string> = new Set(['EP-07.availableCash', 'EP-07.availableShares', 'EP-06.costProtection']);
const isPortfolioIssue = (path: string): boolean => /^(account|declaration|costBasis)(\.|$)/.test(path);

/**
 * Evaluate an explicit snapshot. The profile is a conjunction of required rules, so one demonstrated FAIL decides the
 * result even if independent portfolio evidence is missing. Any other missing, invalid or stale input (market, technical,
 * fundamental, policy, identity) keeps UNAVAILABLE dominant, because it can cast doubt on the failing rule itself. No I/O.
 */
export function evaluateStrategyPropia(context: CoreEvaluationContext): CoreResultDTO {
  const input = validateStrategyInput(context);
  const result = evaluateStrategyRules(input);
  const incomplete = result.issues.length > 0 || result.checks.some(check => check.outcome === 'UNAVAILABLE');
  const passed = !incomplete && result.checks.every(check => check.outcome === 'PASS' || check.outcome === 'NOT_APPLICABLE');
  const demonstratedFail = result.checks.some(check => check.outcome === 'FAIL');
  const onlyPortfolioMissing = result.issues.every(issue => isPortfolioIssue(issue.path))
    && result.checks.every(check => check.outcome !== 'UNAVAILABLE' || PORTFOLIO_RULES.has(check.metric));
  const conclusiveFail = incomplete && demonstratedFail && onlyPortfolioMissing;
  const status = conclusiveFail ? 'FAIL' : incomplete ? 'UNAVAILABLE' : passed ? 'PASS' : 'FAIL';
  const evidence: CoreEvidence[] = [...result.checks.map(item => ({ ...item })), ...result.operational];

  function record(metric: string, value: number | string | undefined, threshold: string, interpretation: string): void {
    evidence.push({ metric, observedValue: value ?? 'NOT_PROVIDED', thresholdValue: threshold, interpretation });
  }

  record('EP-12.inputId', input.inputId, 'explicit input reference', 'Input correlation');
  record('EP-12.contractId', input.contractId, 'explicit contract reference', 'Option contract correlation');
  record('EP-12.policyId', input.policy?.id, 'explicit approved policy', 'Policy supplied by caller');
  record('EP-12.approvalRef', input.policy?.approvalRef, 'approval reference', 'Approval provenance; offline evaluator cannot authenticate approval');
  record('EP-02.currency', input.currency, 'USD', 'All monetary values are explicitly USD');
  record('EP-02.contractQuantity', input.contractQuantity, 'positive safe integer', 'Number of contracts');
  record('EP-02.contractMultiplier', input.contractMultiplier, 'explicit positive safe integer', 'Underlying units per contract; no default 100');
  record('EP-02.units', input.units, 'quantity * multiplier', 'Required underlying units');
  record('EP-08.totalFees', input.totalFees, 'nonnegative USD total', 'Fees subtracted once');
  record('EP-08.referenceBasis', 'STRIKE_NOTIONAL', 'strike * quantity * multiplier', 'Reference denominator, not historical CC investment');
  if (result.metrics) {
    record('EP-08.grossPremium', result.metrics.grossPremium, 'USD total', 'Current selected unit premium * units');
    record('EP-08.referenceCapital', result.metrics.referenceCapital, 'USD STRIKE_NOTIONAL', 'No premium credited toward collateral');
    record('EP-08.periodReturn', result.metrics.periodReturn ?? 'NOT_APPLICABLE', 'fraction', 'Net premium / reference capital for positive DTE');
    record('EP-09.monthlyEquivalent', result.metrics.monthlyEquivalent ?? 'NOT_APPLICABLE', 'annualized / 12', 'Simple equivalent, not monthly compounding');
  }
  for (const observation of input.observations) {
    record(`EP-12.${observation.name}.source`, observation.source, 'explicit source', 'Observation provenance');
    record(`EP-12.${observation.name}.observedAt`, observation.observedAt, `<= ${input.identity.asOf}`, 'Observation cut-off');
    record(`EP-12.${observation.name}.symbol`, observation.symbol, input.identity.symbol, 'Observation identity');
    record(`EP-03.${observation.name}.ageSeconds`, observation.ageSeconds,
      input.policy ? `<= ${input.policy.maxObservationAgeSeconds}` : 'explicit age policy required', 'Age at asOf, not at wall-clock time');
  }
  for (const issue of result.issues) {
    record(`EP-12.issue.${issue.path}`, issue.code, 'required valid input', issue.message);
  }
  for (const issue of input.acceptanceIssues) {
    record(`EP-10.willingToOwn.issue.${issue.path}`, issue.code, 'ORDER_CONFIRMATION', `${issue.message} (no participa en [EP-11])`);
  }
  if (input.cspSupportAbsent) record('EP-15.analysisRef', JSON.stringify(input.cspSupportAbsent.analysisRef),
    'complete identified analysis at asOf', 'Caller evidence; no cross-core calculation or invented support');

  // Confidence encodes evidence completeness only; neither field encodes PoP.
  return CoreResultDTOSchema.parse({
    coreId: 'ESTRATEGIA_PROPIA', version: STRATEGY_PROPIA_VERSION,
    symbol: input.identity.symbol, strategy: input.identity.strategy, timeframe: input.identity.timeframe,
    evaluatedAt: input.identity.evaluatedAt, asOf: input.identity.asOf,
    source: 'LocalEngine',
    freshnessSeconds: (Date.parse(input.identity.evaluatedAt) - Date.parse(input.identity.asOf)) / 1000,
    status, score: passed ? 1 : 0, confidence: incomplete ? 0 : 1, signal: passed ? 'SELL' : 'NONE',
    explanation: `${status}: ${conclusiveFail ? 'Incumplimiento demostrado con evidencia válida; además falta evidencia de cartera independiente (no oculta el incumplimiento), revisar razones y evidencia.' : incomplete ? 'Evaluación incompleta; revisar razones y evidencia.' : passed ? 'Todas las reglas del perfil inicial cumplen.' : 'Datos completos; alguna regla incumple.'} Score expresa cumplimiento y confidence completitud, nunca probabilidad de beneficio.`,
    limitations: [
      'Score binario de cumplimiento; confidence solo indica completitud de evidencia validada, no certeza de mercado.',
      'freshnessSeconds mide la edad del corte asOf; la antigüedad de cada observación está en evidence.',
      'STRIKE_NOTIONAL es una base de referencia; no representa rendimiento total ni capital histórico de CC.',
      'Snapshots y aprobación de política son responsabilidad del llamador; no se verifican saldos reales ni se ejecutan órdenes.',
      ...(input.identity.strategy === 'CASH_SECURED_PUT'
        ? ['La aceptación de asignación CSP no forma parte de este análisis: se exige al confirmar la orden.'] : []),
      ...result.issues.map(issue => `${issue.path}: ${issue.code} — ${issue.message}`),
    ],
    evidence,
  });
}
