import type { CoreStrategy } from '@sixseven/contracts';

/**
 * Synthetic test inputs only. Every threshold below is a TEST EXAMPLE taken
 * from the C05 design; none is an approved production default.
 */
export const TEST_POLICY = {
  id: 'FIXTURE-ONLY',
  approvalRef: 'TEST-ONLY-NOT-PRODUCTION',
  maxPcrCsp: 1.3,
  maxPcrOi: 1.3,
  unusualVolumeThreshold: 2.0,
  minCallOiConcentrationFraction: 0.25,
  maxObservationAgeSeconds: 86_400,
  // Mínimos de cobertura por métrica (INS-09): el evaluador no tiene valores propios, así que toda política de
  // prueba debe declararlos o la métrica correspondiente no se calcula.
  minOiCoverageFraction: 0.4,
  minVolumeCoverageFraction: 0.4,
  // Mínimo de cobertura del historial de sesiones del contrato (INS-11): mismo principio, sin valor implícito.
  minVolumeHistoryCoverageFraction: 0.4,
};

/**
 * Symmetric chain: every strike has 100 calls and 100 puts.
 * Manual oracle: cash loss 90 => 3000, 100 => 2000, 110 => 3000, so Max Pain = 100.
 */
export const SYMMETRIC_CHAIN = [
  { strike: 90, callOi: 100, putOi: 100 },
  { strike: 100, callOi: 100, putOi: 100 },
  { strike: 110, callOi: 100, putOi: 100 },
];

export const BASE_MARKET = {
  expirationDate: '2026-12-18',
  spotPrice: 100,
  selectedStrike: 95,
  putVolume: 9000,
  callVolume: 10000,
  putOpenInterest: 300,
  callOpenInterest: 300,
  currentTotalVolume: 19000,
  avgDailyVolume20D: 10000,
  strikes: SYMMETRIC_CHAIN,
  // Cobertura DECLARADA completa (INS-08): esta cadena sintética ES el vencimiento entero. Sin declararla, el
  // evaluador no infiere que lo sea y las métricas no se calculan.
  oiCoverage: { publishedContracts: 6, totalContracts: 6, usableStrikes: 3, totalStrikes: 3 },
  volumeCoverage: { publishedContracts: 6, totalContracts: 6 },
};

type Overrides = {
  strategy?: CoreStrategy;
  market?: Record<string, unknown>;
  policy?: Record<string, unknown> | null;
  input?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

/** Builds a fresh, mutable CoreEvaluationContext-shaped object per call. */
export function institutionalFixture(overrides: Overrides = {}) {
  const market: Record<string, unknown> = { ...BASE_MARKET, strikes: SYMMETRIC_CHAIN.map(s => ({ ...s })), ...overrides.market };
  const strategy = overrides.strategy ?? 'CASH_SECURED_PUT';
  const occ = `TEST261218${strategy === 'CASH_SECURED_PUT' ? 'P' : 'C'}${String(Math.round(Number(market.selectedStrike) * 1000)).padStart(8, '0')}`;
  const input: Record<string, unknown> = {
    observedAt: '2026-11-07T11:00:00.000Z',
    source: 'FIXTURE',
    market,
    // INS-04 por contrato: línea base y volumen de la sesión del contrato seleccionado (misma fuente sintética).
    contractVolume: { contractSymbol: occ, avgDailyVolume20D: 10000, sessionCount: 20, currentVolume: 19000, currentSessionDate: '2026-11-07' },
    ...(overrides.policy === null ? {} : { policy: { ...TEST_POLICY, ...overrides.policy } }),
    ...overrides.input,
  };
  return {
    symbol: 'TEST',
    strategy: overrides.strategy ?? 'CASH_SECURED_PUT',
    timeframe: '1D',
    asOf: '2026-11-07T12:00:00.000Z',
    evaluatedAt: '2026-11-07T12:01:00.000Z',
    institutionalInput: input,
    ...overrides.context,
  } as { symbol: string; strategy: CoreStrategy; timeframe: string; asOf?: string; evaluatedAt?: string; institutionalInput?: Record<string, unknown> };
}
