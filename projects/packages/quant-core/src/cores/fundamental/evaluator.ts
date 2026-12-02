import { CoreResultDTOSchema, type CoreEvaluationContext, type CoreEvidence, type CoreEvidenceOutcome, type CoreResultDTO } from '@sixseven/contracts';
import { validateFundamentalInput } from './input.js';
import {
  CC_DEBT_EXCEPTION_SCORE_CAP,
  CC_LIQUIDITY_EXCEPTION_SCORE,
  FAIL_SCORE_CEILING,
  evaluateFundamentalRules,
  policyRequired,
  type RuleCheck,
} from './rules.js';
import { USER_MODIFIED_POLICY_SUFFIX, USER_MODIFIED_POLICY_THRESHOLD } from '../policies/academicC05.js';

export const FUNDAMENTAL_VERSION = '1.0.0';

const BASE_LIMITATIONS = [
  'Los ratios contables (EPS, D/E, Current/Quick) son indicadores estáticos de balances pasados y no constituyen garantías de solvencia futura, dictámenes de quiebra legal ni certificaciones crediticias.',
  'Score y confidence miden cumplimiento de perfil analítico y completitud/frescura de datos; no representan la Probabilidad de Beneficio (PoP), reservada para el Core 7 Monte Carlo.',
  'Los umbrales provienen de la política suministrada por el llamador; el evaluador no puede autenticar su aprobación y no aplica valores predeterminados.',
];

/**
 * Pure evaluation of an explicit snapshot: no clock, network or persistence.
 * Precedence UNAVAILABLE > FAIL > PASS. Identity errors throw (C00 cannot
 * represent a DTO without a valid symbol, strategy, asOf and evaluatedAt).
 */
export function evaluateFundamental(context: CoreEvaluationContext): CoreResultDTO {
  const input = validateFundamentalInput(context);
  const { identity, metrics, policy, issues, ageSeconds } = input;
  // An invalid veto policy (not 0 < veto <= min) is never evaluated: no PASS and no Covered Call exception can result.
  const vetoPolicyInvalid = issues.some(issue => issue.path.startsWith('policy.veto'));
  const evaluated = metrics && !vetoPolicyInvalid ? evaluateFundamentalRules(identity.strategy, metrics, policy) : undefined;

  const checks: RuleCheck[] = evaluated ? evaluated.rules.flatMap(rule => rule.checks) : [];
  if (policy?.maxObservationAgeSeconds === undefined) checks.push(policyRequired('FND-01.maxObservationAgeSeconds'));

  const incomplete = issues.length > 0 || !evaluated || checks.some(check => check.outcome === 'UNAVAILABLE');
  const failed = !incomplete && evaluated.rules.some(rule => rule.outcome === 'FAIL');
  const status = incomplete ? 'UNAVAILABLE' : failed ? 'FAIL' : 'PASS';

  let score = 0;
  const warnings: string[] = evaluated ? [...evaluated.liquidity.warnings] : [];
  if (status === 'PASS' && evaluated) {
    score = 1;
    if (evaluated.solvency.exceptionApplied) {
      score = Math.min(score, CC_DEBT_EXCEPTION_SCORE_CAP);
      warnings.push('Penalización de score: D/E por encima del umbral general admitido por la excepción de política Covered Call.');
    }
    if (evaluated.liquidity.exceptionApplied) score = Math.min(score, CC_LIQUIDITY_EXCEPTION_SCORE);
  } else if (status === 'FAIL' && evaluated && !evaluated.liquidity.veto) {
    const passed = evaluated.rules.filter(rule => rule.outcome === 'PASS').length;
    score = (FAIL_SCORE_CEILING * passed) / evaluated.rules.length;
  }

  // Confidence = completeness (all required data valid) scaled by observation freshness.
  const maxAge = policy?.maxObservationAgeSeconds;
  let confidence = 0;
  if (!incomplete && ageSeconds !== undefined && maxAge !== undefined) {
    confidence = maxAge > 0 ? Math.min(1, Math.max(0, 1 - ageSeconds / maxAge)) : ageSeconds === 0 ? 1 : 0;
  }

  const evidence: CoreEvidence[] = checks.map(item => ({ ...item }));
  const record = (metric: string, value: number | string | undefined | null, threshold: number | string, interpretation: string, outcome?: CoreEvidenceOutcome) =>
    evidence.push({ metric, observedValue: value ?? 'NOT_PROVIDED', thresholdValue: threshold, interpretation,
      ...(outcome === undefined ? {} : { outcome }) });
  const ageDateInvalid = issues.some(issue => issue.path === (policy?.freshnessBasis === 'SOURCE_DATES' ? 'publishedAt' : 'observedAt') && issue.code === 'INVALID_DATA');
  const ageOutcome: CoreEvidenceOutcome = ageDateInvalid || ageSeconds === undefined || !Number.isFinite(ageSeconds) || ageSeconds < 0 || maxAge === undefined
    ? 'UNAVAILABLE' : ageSeconds > maxAge ? 'FAIL' : 'PASS';

  record('FND-01.asOf', identity.asOf, `<= ${identity.evaluatedAt}`, 'Corte del snapshot; no se consulta el reloj del sistema');
  record('FND-01.observedAt', input.observedAt, `<= ${identity.asOf}`, 'Instante de OBTENCIÓN del dato (no es su fecha de publicación)');
  record('FND-01.publishedAt', input.publishedAt, `<= ${identity.asOf}`, 'Fecha de PUBLICACIÓN del dato por la fuente; sin ella la frescura por fuente no es evaluable');
  record('FND-01.periodEnd', input.periodEnd, 'YYYY-MM-DD', 'Fin del PERÍODO financiero al que se refiere el dato (informativo)');
  record('FND-01.freshnessBasis', policy?.freshnessBasis ?? 'RETRIEVAL', 'SOURCE_DATES | RETRIEVAL', policy?.freshnessBasis === 'SOURCE_DATES' ? 'La antigüedad se mide desde la publicación' : 'La antigüedad se mide desde la obtención (heredado)');
  record('FND-01.ageSeconds', ageSeconds, maxAge === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED' : `<= ${maxAge}`, 'Antigüedad al corte asOf', ageOutcome);
  record('FND-01.source', input.source, 'explicit source', 'Procedencia del snapshot');
  record('FND-01.policyId', policy?.id, policy?.id?.endsWith(USER_MODIFIED_POLICY_SUFFIX) ? USER_MODIFIED_POLICY_THRESHOLD : 'explicit approved policy', 'Política suministrada por el llamador');
  record('FND-01.approvalRef', policy?.approvalRef, 'approval reference', 'Referencia de aprobación; el evaluador offline no puede autenticarla');
  // Resultado propio de cada regla: una regla determinada (p. ej. FND-02 FAIL) queda visible aunque otra regla impida el veredicto global.
  for (const rule of evaluated?.rules ?? []) {
    record(`${rule.id}.outcome`, rule.outcome, 'PASS | FAIL | UNAVAILABLE', `Resultado de la regla ${rule.id} por sí sola; no equivale al veredicto global del core`);
  }
  if (metrics) {
    record('FND-02.revenueGrowthYoY', metrics.revenueGrowthYoY, 'informativo', 'Crecimiento de ingresos; sin umbral aprobado, no determina PASS/FAIL');
    record('FND-03.peRatio', metrics.peRatio, 'informativo', 'Múltiplo P/E opcional; sin umbral aprobado, no determina PASS/FAIL');
  }
  if (evaluated?.liquidity.veto) {
    record(
      'FND-04.insolvencyVeto', 'ACTIVE', 'liquidity zone 3',
      status === 'UNAVAILABLE'
        ? 'Veto de insolvencia identificado (Zona 3); UNAVAILABLE prevalece por datos o política faltantes, sin señal operativa y con score 0.0'
        : 'Veto de insolvencia activo (Zona 3): FAIL con score 0.0 y sin señal operativa',
    );
  }
  for (const issue of issues) record(`FND-01.issue.${issue.path}`, issue.code, 'required valid input', issue.message);

  const explanation =
    status === 'UNAVAILABLE'
      ? 'UNAVAILABLE: datos o política insuficientes, inválidos u obsoletos; revisar evidencia y limitaciones.' +
        (evaluated ? ` Reglas determinadas: ${evaluated.rules.map(rule => `${rule.id}=${rule.outcome}`).join(', ')} (resultado parcial, no es un veredicto global).` : '') +
        (evaluated?.liquidity.veto ? ' El veto de insolvencia (Zona 3) se conserva en la evidencia.' : '')
      : status === 'FAIL'
        ? 'FAIL: datos completos pero al menos una regla fundamental incumple' +
          (evaluated?.liquidity.veto ? ' (filtro estricto de insolvencia activado).' : '.')
        : 'PASS: las reglas fundamentales de rentabilidad, solvencia y liquidez cumplen la política suministrada.';

  return CoreResultDTOSchema.parse({
    coreId: 'FUNDAMENTAL',
    version: FUNDAMENTAL_VERSION,
    symbol: identity.symbol,
    strategy: identity.strategy,
    timeframe: identity.timeframe,
    evaluatedAt: identity.evaluatedAt,
    asOf: identity.asOf,
    source: input.source ?? 'LocalEngine',
    freshnessSeconds: Math.max(0, (Date.parse(identity.evaluatedAt) - Date.parse(identity.asOf)) / 1000),
    status,
    signal: status === 'PASS' ? 'HOLD' : 'NONE',
    score,
    confidence,
    explanation,
    limitations: [
      ...BASE_LIMITATIONS,
      ...warnings,
      ...issues.map(issue => `${issue.path}: ${issue.code} — ${issue.message}`),
    ],
    evidence,
  });
}
