// Con VITE_VITE_MATRIX_OUT=<ruta> las pruebas vuelcan una línea por caso (matriz reproducible); sin ella no escriben nada.
// Fixtures SINTÉTICOS compartidos por la matriz de verificación por modo × core (matriz*.test.tsx).
// Mercado, cuenta y feeds son datos de prueba coherentes con la FORMA que entrega el backend (coreFeeds.ts); no son datos
// reales y no certifican proveedores, fechas ni la aceptación de una orden por un broker.
import React from 'react';
import { appendFileSync, writeFileSync } from 'node:fs';
import { vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Candle, CoreId } from '@sixseven/contracts';
import { AppProvider } from '../../context/AppContext';
import type { CoreFeedsResponse } from '../../services/api';
import { CORE_IDS } from '../confluence/confluenceTypes';
import { LocalCoreEvaluationProvider, type AccountEvidence, type CoreEvaluationRequest } from '../confluence/coreProvider';
import type { ChainRowInput, MarketBundle } from '../screener/screenerTypes';
import { syntheticCandles } from './helpers';

export const ASOF = '2026-11-10T21:00:00.000Z';
export const OBS = '2026-11-10T20:59:00.000Z';
export const now = () => ASOF;
export type Strategy = 'CASH_SECURED_PUT' | 'COVERED_CALL';
export const ALL = [...CORE_IDS] as CoreId[];
export const SELECTIONS: { name: string; enabled: CoreId[] }[] = [
  ...ALL.map((id) => ({ name: `solo ${id}`, enabled: [id] })),
  { name: 'combinación TECNICO+INDICADORES+MONTE_CARLO', enabled: ['TECNICO', 'INDICADORES', 'MONTE_CARLO'] },
  { name: 'los siete juntos', enabled: ALL },
];

export const OUT: string | undefined = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_MATRIX_OUT;
export const log = (line: string) => { if (OUT) appendFileSync(OUT, `${line}\n`); };
export const resetLog = () => { if (OUT) writeFileSync(OUT, ''); };

const field = <T,>(value: T) => ({ value, source: 'TEST_USER_INPUT', observedAt: OBS });

/** Mercado sintético: velas diarias, spot fechado y cadena con puts y calls fechadas. `base` desplaza el precio. */
export function bundle(symbol: string, base = 100): MarketBundle {
  const bars: Candle[] = syntheticCandles(260, '2026-11-10T05:00:00.000Z', base);
  const spot = bars.at(-1)!.close;
  const row = (strike: number, type: 'PUT' | 'CALL', delta: number): ChainRowInput => ({
    strike, expiration: '2026-12-18', optionType: type, symbol: `${symbol}261218${type === 'PUT' ? 'P' : 'C'}${String(Math.round(strike * 1000)).padStart(8, '0')}`,
    bid: 1.4, ask: 1.6, mid: 1.5, iv: 0.3, delta, quoteObservedAt: OBS,
  });
  return {
    symbol, fetchedAt: ASOF,
    candles: { bars, timeframe: '1Day', source: 'ALPACA', asOf: ASOF },
    spot: { price: spot, source: 'TEST_FIXTURE', observedAt: OBS, priceBasis: 'LAST_TRADE', feed: 'TEST_FIXTURE', tradeObservedAt: OBS, quoteObservedAt: null, capturedAt: ASOF },
    chain: [row(Math.round(spot * 0.95), 'PUT', -0.25), row(Math.round(spot * 0.93), 'PUT', -0.3), row(Math.round(spot * 1.05), 'CALL', 0.25), row(Math.round(spot * 1.08), 'CALL', 0.2)],
    chainSource: 'TEST_FIXTURE', errors: [],
  };
}

/** Feeds con la forma del backend: NOTICIAS con lookbackHours/earnings; INSTITUCIONAL por contrato. */
export function feedsFor(symbol: string, contractSymbol?: string, earnings: 'NONE_SCHEDULED' | 'UNKNOWN' | 'SCHEDULED' = 'NONE_SCHEDULED'): CoreFeedsResponse {
  const sym = contractSymbol ?? `${symbol}261218P00100000`;
  const strike = Number(sym.slice(-8)) / 1000;
  const earn = earnings === 'UNKNOWN' ? { status: 'UNKNOWN', dates: [], source: 'FINNHUB', observedAt: OBS }
    : earnings === 'SCHEDULED' ? { status: 'SCHEDULED', dates: [{ date: '2026-12-01', timing: 'AMC' }], source: 'FINNHUB', observedAt: OBS, coverageEnd: '2026-12-18' }
      : { status: 'NONE_SCHEDULED', dates: [], source: 'FINNHUB', observedAt: OBS, coverageEnd: '2026-12-18' };
  return {
    FUNDAMENTAL: { status: 'OK', source: 'FINNHUB', observedAt: OBS, payload: { fundamentalInput: { observedAt: OBS, publishedAt: '2026-10-30T00:00:00.000Z', periodEnd: '2026-09-26', source: 'FINNHUB',
      metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1, peRatio: 18 } } } },
    INSTITUCIONAL: { status: 'OK', source: 'ALPACA', observedAt: OBS, payload: { institutionalInput: { observedAt: OBS, source: 'ALPACA',
      market: { expirationDate: '2026-12-18', spotPrice: strike, selectedStrike: strike, putOpenInterest: 300, callOpenInterest: 300, putVolume: 90, callVolume: 100, currentTotalVolume: 190, openInterestDate: '2026-11-09', quoteAsOf: OBS,
        strikes: [-10, 0, 10].map((d) => ({ strike: strike + d, callOi: 100, putOi: 100 })),
        // Cobertura declarada completa (INS-08): la cadena sintética es el vencimiento entero y así se declara.
        oiCoverage: { publishedContracts: 6, totalContracts: 6, usableStrikes: 3, totalStrikes: 3 },
        volumeCoverage: { publishedContracts: 6, totalContracts: 6 } },
      contractVolume: { contractSymbol: sym, avgDailyVolume20D: 250, sessionCount: 20, currentVolume: 500, currentSessionDate: '2026-11-10' } } } },
    NOTICIAS: { status: 'OK', source: 'ALPACA+FINNHUB', observedAt: OBS, payload: {
      expirationDate: '2026-12-18', lookbackHours: 72, freshnessLimitSeconds: 86_400,
      articles: [{ id: '1', headline: `${symbol} corporate update`, source: 'FINNHUB', publishedAt: '2026-11-10T15:00:00.000Z', symbols: [symbol] }],
      sources: [{ source: 'FINNHUB', status: 'OK', observedAt: OBS }], earnings: earn } },
    OPTION_VOLUME_HISTORY: null,
    parameters: { lookbackHours: 72, freshnessLimitSeconds: 86_400 },
  } as unknown as CoreFeedsResponse;
}

export const accountFor = (symbol: string, strategy: Strategy): AccountEvidence => ({
  snapshotId: 'SYNTH-ACCT', accountId: 'SYNTH-ACCT-1', symbol, currency: 'USD', origin: 'EDUCATIONAL_SIMULATION', educationalAccepted: true, cashBasis: 'USER_INPUT',
  availableCash: field(999_999), willingToOwn: field(true),
  averageCostPerShare: field(strategy === 'COVERED_CALL' ? 100 : null),
  ...(strategy === 'COVERED_CALL' ? { availableShares: field(300) } : {}),
});
/** Rev. 7 ([D1-05]): sin observaciones manuales; la tendencia CC se calcula con las velas diarias del bundle. */
export const observationsFor = (_symbol: string) => ({});

/** Proveedor REAL de cores con espía de solicitudes y resultados. */
export function spyProvider() {
  const real = new LocalCoreEvaluationProvider();
  const requests: CoreEvaluationRequest[] = [];
  const outputs: Awaited<ReturnType<typeof real.evaluate>>[] = [];
  const evaluate = vi.fn(async (r: CoreEvaluationRequest) => { requests.push(r); const out = await real.evaluate(r); outputs.push(out); return out; });
  return { id: real.id, evaluate, requests, outputs };
}
export const mount = (ui: React.ReactElement) => render(<AppProvider>{ui}</AppProvider>);

/** Estado visible de la ficha de un core (la ficha pega el estado al texto siguiente: no se usan límites de palabra). */
export const statusOf = (id: CoreId): string => {
  const text = screen.getByTestId(`card-${id}`).textContent ?? '';
  if (/Desactivado/.test(text)) return 'DESACTIVADO';
  return text.match(/(UNAVAILABLE|DEGRADED|PASS|FAIL)/)?.[1] ?? 'SIN_ESTADO';
};
