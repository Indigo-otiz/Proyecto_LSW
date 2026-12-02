import {
  availabilitySchema, CoreResultDTOSchema, DomainFailureSchema,
  type Availability, type CoreEvaluationContext, type CoreEvidence, type CoreEvidenceOutcome, type CoreResultDTO,
} from '@sixseven/contracts';
import { validateMonteCarloInput, type MonteCarloInput } from './input.js';
import { MonteCarloNumericError } from './numeric.js';
import { createPayoff } from './payoff.js';
import { MONTE_CARLO_ALGORITHM } from './random.js';
import { MONTE_CARLO_PATHS, simulateTerminalPrices } from './simulation.js';
import { percentiles, summarizeDistribution, type DistributionSummary, type Percentiles } from './statistics.js';

export const MONTE_CARLO_VERSION = '1.0.0';
const SimulationEnvelope = availabilitySchema(DomainFailureSchema.shape.details.unwrap());

export interface MonteCarloSummary {
  readonly algorithm: string; readonly version: string; readonly seed: number;
  readonly pathCount: number; readonly steps: number; readonly timeToExpiryYears: number;
  readonly inputId: string; readonly contractId: string; readonly policyId: string; readonly approvalRef: string;
  readonly currency: 'USD'; readonly spot: number; readonly strike: number;
  readonly annualIV: number; readonly annualDrift: number; readonly premiumPerUnit: number;
  readonly totalFees: number; readonly contractQuantity: number; readonly contractMultiplier: number;
  readonly units: number; readonly netPremiumPerUnit: number; readonly breakeven: number;
  readonly maximumPnlPerUnit: number; readonly probabilityOfProfit: number;
  readonly pricePercentiles: Percentiles; readonly pnl: DistributionSummary;
}
export interface MonteCarloEvaluation {
  readonly coreResult: CoreResultDTO;
  readonly simulation: Availability<MonteCarloSummary>;
}

function calculate(input: MonteCarloInput, strategy: CoreResultDTO['strategy']): MonteCarloSummary {
  const simulated = simulateTerminalPrices({ spot: input.market.spot, sigma: input.volatility.annualIV,
    drift: input.drift.annualRate, horizonMs: input.horizonMs, seed: input.seed });
  const payoff = createPayoff({ strategy, spot: input.market.spot, strike: input.market.strike,
    premiumPerUnit: input.market.premiumPerUnit, totalFees: input.totalFees,
    contractQuantity: input.contractQuantity, contractMultiplier: input.contractMultiplier });
  const pnl = summarizeDistribution(simulated.terminalPrices.map(price => payoff.at(price).total));
  return {
    algorithm: MONTE_CARLO_ALGORITHM, version: MONTE_CARLO_VERSION, seed: input.seed,
    pathCount: simulated.pathCount, steps: simulated.steps, timeToExpiryYears: simulated.timeToExpiryYears,
    inputId: input.inputId, contractId: input.contractId, policyId: input.policy.id, approvalRef: input.policy.approvalRef,
    currency: input.currency, spot: input.market.spot, strike: input.market.strike,
    annualIV: input.volatility.annualIV, annualDrift: input.drift.annualRate,
    premiumPerUnit: input.market.premiumPerUnit, totalFees: input.totalFees,
    contractQuantity: input.contractQuantity, contractMultiplier: input.contractMultiplier,
    units: payoff.units, netPremiumPerUnit: payoff.netPremiumPerUnit,
    breakeven: payoff.breakeven, maximumPnlPerUnit: payoff.maximumPnlPerUnit,
    probabilityOfProfit: pnl.probabilityOfNonNegative,
    pricePercentiles: percentiles(simulated.terminalPrices), pnl,
  };
}

/** One calculation shared by the detailed API and the C00 plugin facade. */
export function evaluateMonteCarloDetailed(context: CoreEvaluationContext): MonteCarloEvaluation {
  const validated = validateMonteCarloInput(context);
  const { identity, input, issues, observations, references } = validated;
  const evidence: CoreEvidence[] = [];
  function record(metric: string, value: number | string, threshold: number | string, interpretation: string, outcome?: CoreEvidenceOutcome): void {
    evidence.push({ metric: `MC.${metric}`, observedValue: value, thresholdValue: threshold, interpretation, ...(outcome !== undefined ? { outcome } : {}) });
  }
  const maxObsAgeLimit = typeof references.maxObservationAgeSeconds === 'number' ? references.maxObservationAgeSeconds : undefined;
  const ageOutcome = (age: number): CoreEvidenceOutcome =>
    maxObsAgeLimit === undefined || !Number.isFinite(age) || age < 0
      ? 'UNAVAILABLE'
      : age > maxObsAgeLimit ? 'FAIL' : 'PASS';
  let status: CoreResultDTO['status'] = validated.status === 'DEGRADED' ? 'DEGRADED' : 'UNAVAILABLE';
  const firstIssue = issues.find(x => x.code !== 'STALE_DATA') ?? issues[0];
  let simulation: Availability<MonteCarloSummary> = {
    availability: 'UNAVAILABLE', value: null, reason: { code: firstIssue?.code ?? 'INVALID_DATA' },
  };
  if (input && validated.status === 'READY') {
    try {
      const value = calculate(input, identity.strategy);
      simulation = { availability: 'AVAILABLE', value, reason: null };
      status = value.probabilityOfProfit >= input.policy.minPoP ? 'PASS' : 'FAIL';
    } catch (error) {
      // Only known numerical failures become availability. Programmer errors remain visible.
      if (!(error instanceof MonteCarloNumericError)) throw error;
      record(`issue.${error.path}`, error.code, 'finite representable calculation',
        'Simulación completa invalidada; sin recorte, reintento ni estadísticas parciales.');
    }
  }
  for (const key of ['inputId', 'contractId', 'policyId', 'approvalRef', 'minPoP', 'maxObservationAgeSeconds']) {
    record(key, references[key] ?? 'NOT_PROVIDED', 'explicit snapshot', 'Referencia declarada por el llamador.');
  }
  for (const observation of observations) {
    record(`${observation.name}.source`, observation.source, 'explicit source', 'Procedencia declarada, no autenticada.');
    record(`${observation.name}.observedAt`, observation.observedAt, identity.asOf, 'Corte de observación.');
    record(`${observation.name}.symbol`, observation.symbol, identity.symbol, 'Correlación del subyacente.');
    record(`${observation.name}.ageSeconds`, observation.ageSeconds,
      references.maxObservationAgeSeconds ?? 'NOT_PROVIDED', 'Edad al corte asOf, no al reloj del equipo.',
      ageOutcome(observation.ageSeconds));
  }
  if (observations.length > 0) {
    const maxObservedAge = Math.max(...observations.map(x => x.ageSeconds));
    const hasInvalidAge = observations.some(x => !Number.isFinite(x.ageSeconds) || x.ageSeconds < 0);
    record('maximumObservedAgeSeconds', maxObservedAge,
      references.maxObservationAgeSeconds ?? 'NOT_PROVIDED', 'Máximo observado; cada edad conserva su fuente.',
      hasInvalidAge ? 'UNAVAILABLE' : ageOutcome(maxObservedAge));
  }
  for (const issue of issues) {
    record(`issue.${issue.path}`, issue.code, 'valid available observation', 'Dato ausente, inválido o fuera de frescura.');
  }
  record('requestedPaths', MONTE_CARLO_PATHS, MONTE_CARLO_PATHS, 'Presupuesto fijo; no certifica ejecución si falta resumen.');
  record('ccBasis', 'SNAPSHOT_SPOT', 'prospective', 'No es costo histórico de la cartera.');
  if (simulation.availability === 'AVAILABLE') {
    const summary = simulation.value;
    for (const key of ['algorithm', 'version', 'seed', 'pathCount', 'steps', 'timeToExpiryYears',
      'currency', 'spot', 'strike', 'annualIV', 'annualDrift', 'premiumPerUnit', 'totalFees',
      'contractQuantity', 'contractMultiplier', 'units', 'netPremiumPerUnit', 'breakeven',
      'maximumPnlPerUnit', 'probabilityOfProfit'] as const) {
      record(key, summary[key], key === 'probabilityOfProfit' ? input!.policy.minPoP : 'model parameters',
        'Cálculo terminal condicional a los supuestos explícitos.',
        key === 'probabilityOfProfit' ? (summary.probabilityOfProfit >= input!.policy.minPoP ? 'PASS' : 'FAIL') : undefined);
    }
    for (const key of ['p5', 'p50', 'p95'] as const) {
      record(`price.${key}`, summary.pricePercentiles[key], 'USD per underlying unit', 'Percentil de precio terminal.');
      record(`pnl.${key}`, summary.pnl.percentiles[key], 'USD total', 'Percentil del P&L total de la composición.');
    }
    record('pnl.mean', summary.pnl.mean, 'USD total', 'Media del P&L terminal.');
    record('pnl.min', summary.pnl.min, 'USD total', 'Mínimo muestral, no límite de pérdida garantizado.');
    record('pnl.max', summary.pnl.max, 'USD total', 'Máximo muestral.');
    record('nonNegativeCount', summary.pnl.nonNegativeCount, MONTE_CARLO_PATHS, 'Incluye P&L igual a cero.');
    record('samplingStandardError', summary.pnl.samplingStandardError, 'estimated binomial sampling error',
      'En extremos vale0 sin garantizar probabilidad verdadera0/1; no es precisión predictiva.');
  } else {
    record('probabilityOfProfit', 'UNAVAILABLE', 'calculation required', 'Score0 indica ausencia del voto, no PoP calculada.', 'UNAVAILABLE');
  }
  const available = simulation.availability === 'AVAILABLE';
  const coreResult = CoreResultDTOSchema.parse({
    ...identity, coreId: 'MONTE_CARLO', version: MONTE_CARLO_VERSION, source: 'LocalEngine',
    freshnessSeconds: (Date.parse(identity.evaluatedAt) - Date.parse(identity.asOf)) / 1000,
    status, score: simulation.availability === 'AVAILABLE' ? simulation.value.probabilityOfProfit : 0,
    confidence: available ? 1 : 0,
    signal: status === 'PASS' ? 'SELL' : status === 'FAIL' ? 'HOLD' : 'NONE',
    explanation: `${status}: ${available ? 'PoP terminal estimada con GBM e IV explícita; incluye equilibrio.'
      : 'PoP no disponible; consultar razones y evidencia, sin sustituciones.'} `
      + 'SELL identifica una opción candidata, no acciones vendidas ni una orden. Confidence mide completitud.',
    limitations: [
      'PoP condicional al modelo de escenario; IV y drift no identifican ni certifican probabilidad física real.',
      'Confidence representa completitud, no precisión predictiva ni error de muestreo.',
      'Error de muestreo estimado0 en PoP0/1 no garantiza probabilidad verdadera0/1.',
      'GBM constante sin saltos, earnings, cambios de volatilidad, ejercicio anticipado ni dividendos discretos.',
      'Pagos terminales; base CC spot prospectiva, sin costo histórico, carry ni reinversión de prima.',
      'Fuentes, aprobación de política y capacidad real CC/CSP no se autentican; no se ejecutan órdenes.',
      'freshnessSeconds mide evaluatedAt-asOf; edades por observación figuran separadamente en evidencia.',
      ...issues.map(issue => `${issue.path}: ${issue.code}`),
      ...(!available && issues.length === 0 ? ['NUMERIC_ERROR: cálculo no representable; resumen descartado íntegramente.'] : []),
    ], evidence,
  });
  SimulationEnvelope.parse(simulation);
  return { coreResult, simulation };
}

export function evaluateMonteCarlo(context: CoreEvaluationContext): CoreResultDTO {
  return evaluateMonteCarloDetailed(context).coreResult;
}
