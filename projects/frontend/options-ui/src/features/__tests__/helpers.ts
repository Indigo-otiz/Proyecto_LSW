import type { Candle, CoreId, CoreResultDTO, CoreStatus, CoreStrategy } from '@sixseven/contracts';
import type { CandleSeries, CoreEvaluationRequest } from '../confluence/coreProvider';

export const AS_OF = '2026-11-10T15:00:00.000Z';

/** Fixture sintético de prueba: nunca se presenta como resultado real. */
export function dto(
  coreId: CoreId,
  status: CoreStatus,
  score: number,
  over: Partial<CoreResultDTO> = {},
): CoreResultDTO {
  return {
    coreId,
    version: '1.0.0',
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT' as CoreStrategy,
    timeframe: '1Day',
    evaluatedAt: '2026-11-10T15:00:01.000Z',
    asOf: AS_OF,
    source: 'TEST_FIXTURE',
    freshnessSeconds: 1,
    status,
    signal: status === 'PASS' ? 'SELL' : 'NONE',
    score,
    confidence: status === 'UNAVAILABLE' ? 0 : 1,
    explanation: `${coreId} ${status}`,
    limitations: [],
    evidence: [],
    ...over,
  };
}

export const ALL_IDS: CoreId[] = [
  'ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO',
];

export const ASOF = '2026-11-10T21:00:00.000Z';
export const EVAL = '2026-11-10T21:00:01.000Z';

/** Serie sintética determinista (solo para pruebas; nunca se presenta como datos reales). */
export function syntheticCandles(n = 260, endExclusive = '2026-11-10T05:00:00.000Z', base = 100): Candle[] {
  const end = Date.parse(endExclusive);
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const ts = end - (n - i) * 86_400_000;
    const close = base + i * 0.05 + Math.sin(i / 4) * 3;
    const open = close - Math.cos(i / 4) * 0.4;
    out.push({
      timestamp: new Date(ts).toISOString(),
      time: ts / 1000,
      open,
      high: Math.max(open, close) + 0.8,
      low: Math.min(open, close) - 0.8,
      close,
      volume: 1_000_000 + i,
    });
  }
  return out;
}

export function baseRequest(over: Partial<CoreEvaluationRequest> = {}): CoreEvaluationRequest {
  const bars = syntheticCandles();
  const series: CandleSeries = { bars, timeframe: '1Day', source: 'ALPACA', asOf: ASOF };
  const spot = bars.at(-1)!.close;
  return {
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    asOf: ASOF,
    evaluatedAt: EVAL,
    candles: series,
    spot: { price: spot, source: 'TEST_FIXTURE', observedAt: '2026-11-10T20:59:00.000Z' },
    option: {
      symbol: 'AAPL261218P00100000',
      optionType: 'PUT',
      strike: Math.round(spot * 0.95),
      expirationDate: '2026-12-18',
      bid: 1.4,
      ask: 1.6,
      mid: 1.5,
      iv: 0.3,
      delta: -0.25,
      source: 'TEST_FIXTURE',
      observedAt: '2026-11-10T20:59:00.000Z',
    },
    ...over,
  };
}


// ---- fixtures de pantalla (mercado sintético; nunca datos reales)
import type { ChainRowInput, MarketBundle } from '../screener/screenerTypes';

export function putRowFixture(strike: number, delta: number, over: Partial<ChainRowInput> = {}): ChainRowInput {
  return {
    strike, expiration: '2026-12-18', optionType: 'PUT', symbol: `TEST261218P${String(strike * 1000).padStart(8, '0')}`,
    bid: 1.4, ask: 1.6, mid: 1.5, iv: 0.3, delta, quoteObservedAt: null, ...over,
  };
}

export function bundleFixture(symbol: string, over: Partial<MarketBundle> = {}): MarketBundle {
  const bars = syntheticCandles();
  const spot = bars.at(-1)!.close;
  return {
    symbol,
    fetchedAt: ASOF,
    candles: { bars, timeframe: '1Day', source: 'ALPACA', asOf: ASOF },
    spot: { price: spot, source: 'TEST_FIXTURE', observedAt: '2026-11-10T20:59:00.000Z', priceBasis: 'LAST_TRADE', feed: 'TEST_FIXTURE', tradeObservedAt: '2026-11-10T20:59:00.000Z', quoteObservedAt: null, capturedAt: ASOF },
    chain: [putRowFixture(Math.round(spot * 0.93), -0.3), putRowFixture(Math.round(spot * 0.95), -0.25), putRowFixture(Math.round(spot * 0.8), -0.1)],
    chainSource: 'TEST_FIXTURE',
    errors: [],
    ...over,
  };
}

/** D1-b synthetic domain fixture: explicit dates/policy, independent of the #76 null defaults above. */
export function d1bCspRequest(over: Partial<CoreEvaluationRequest> = {}): CoreEvaluationRequest {
  const asOf = '2026-10-26T21:00:00.000Z';
  const observedAt = '2026-10-26T20:59:00.000Z';
  const bars: Candle[] = [103, 100, 103, 104, 100, 104, 103].map((low, i) => {
    const ms = Date.parse('2026-10-26T14:00:00.000Z') + i * 3_600_000;
    return { timestamp: new Date(ms).toISOString(), time: ms / 1000, open: 105, high: 110, low, close: 105, volume: 10 };
  });
  const spot = { price: 105, source: 'TEST_FIXTURE', observedAt, priceBasis: 'LAST_TRADE' as const,
    feed: 'TEST_FIXTURE', tradeObservedAt: observedAt, quoteObservedAt: null, capturedAt: asOf };
  const field = <T,>(value: T) => ({ value, source: 'TEST_USER_INPUT', observedAt });
  return {
    symbol: 'TEST', strategy: 'CASH_SECURED_PUT', asOf, evaluatedAt: '2026-10-26T21:01:00.000Z',
    candles: { bars, timeframe: '1Hour', source: 'ALPACA', asOf }, spot,
    option: { symbol: 'TEST261125P00099000', optionType: 'PUT', strike: 99, expirationDate: '2026-11-25',
      bid: 1.9, ask: 2.1, mid: 2, iv: 0.3, delta: -0.25, source: 'TEST_CONTRACT', observedAt },
    assumptions: { totalFees: 1 }, only: ['ESTRATEGIA_PROPIA'],
    accountEvidence: { snapshotId: 'D1B-EDUCATIONAL-SNAPSHOT', accountId: 'D1B-TEST-ACCOUNT', symbol: 'TEST', currency: 'USD',
      origin: 'EDUCATIONAL_SIMULATION', educationalAccepted: true, cashBasis: 'USER_INPUT',
      availableCash: field(9900), willingToOwn: field(true), averageCostPerShare: field(null) },
    supplementary: {
      TECNICO: { technicalInput: { inputId: 'D1B-TEST-C03', currency: 'USD', strike: 99,
        policy: { id: 'D1B-TEST-C03', version: '1', pivotLeft: 1, pivotRight: 1, minTouchSeparationBars: 3,
          levelToleranceFraction: 0.01, ccMaxDistanceFraction: 0.05, maxHistoryAgeSeconds: 432000, maxQuoteAgeSeconds: 345600 },
        history: { availability: 'AVAILABLE', reason: null, value: { seriesId: 'D1B-HISTORY', symbol: 'TEST', timeframe: '1Hour',
          source: 'TEST_HISTORY', priceAdjustment: 'RAW', historicalRange: { from: bars[0]!.timestamp, to: asOf },
          bars: bars.map(candle => ({ candle, closedAt: new Date(Date.parse(candle.timestamp) + 3_600_000).toISOString() })) } },
        quote: { availability: 'AVAILABLE', reason: null, value: { symbol: 'TEST', source: 'TEST_FIXTURE', observedAt, spot: 105 } } } },
      FUNDAMENTAL: { fundamentalInput: { source: 'TEST_FIXTURE', observedAt, publishedAt: '2026-10-25T12:00:00.000Z', periodEnd: '2026-09-30',
        metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1, peRatio: 18 } } },
    },
    ...over,
  };
}

/**
 * CC de referencia con historial HORARIO (fixture grabado en la equivalencia): la tendencia CC automática ([D1-05], rev. 7)
 * no se determina con velas horarias, así que ESTRATEGIA_PROPIA queda UNAVAILABLE por tendencia. Solo para la equivalencia.
 */
export function d1bCcRequestHourly(over: Partial<CoreEvaluationRequest> = {}): CoreEvaluationRequest {
  const csp = d1bCspRequest();
  const observedAt = csp.option!.observedAt!;
  return { ...csp, strategy: 'COVERED_CALL',
    option: { ...csp.option!, symbol: 'TEST261125C00110000', optionType: 'CALL', strike: 110, delta: 0.25 },
    accountEvidence: { ...csp.accountEvidence!, availableShares: { value: 100, source: 'TEST_USER_INPUT', observedAt },
      averageCostPerShare: { value: 104, source: 'TEST_USER_INPUT', observedAt } },
    ...over };
}

/**
 * CC con 60 sesiones DIARIAS cerradas y verificadas (sintético TEST-ONLY). `trendReturn` fija el rendimiento de las
 * últimas 20 sesiones; el método objetivo de Estrategia propia ([D1-05]) clasifica: 0 → NEUTRAL, 0.05 → SLIGHTLY_BULLISH,
 * -0.06 → OTHER. Nunca se aporta una tendencia declarada.
 */
export function d1bCcRequest(over: Partial<CoreEvaluationRequest> = {}, trendReturn = 0): CoreEvaluationRequest {
  const base = d1bCcRequestHourly();
  const asOf = base.asOf;
  const lastOpen = Date.parse('2026-10-26T13:30:00.000Z');
  const closes = [...Array.from({ length: 40 }, () => 105), ...Array.from({ length: 20 }, (_, i) => 105 * (1 + trendReturn * (i + 1) / 20))];
  const bars: Candle[] = closes.map((close, i) => {
    const ms = lastOpen - (closes.length - 1 - i) * 86_400_000;
    return { timestamp: new Date(ms).toISOString(), time: ms / 1000, open: close, high: close + 1, low: close - 1, close, volume: 1000 };
  });
  const tecnico = (base.supplementary!.TECNICO as { technicalInput: Record<string, unknown> }).technicalInput;
  const history = tecnico.history as { value: Record<string, unknown> };
  return { ...base,
    candles: { bars, timeframe: '1Day', source: 'ALPACA', asOf },
    supplementary: { ...base.supplementary!, TECNICO: { technicalInput: { ...tecnico,
      history: { ...history, value: { ...history.value, timeframe: '1Day', historicalRange: { from: bars[0]!.timestamp, to: asOf },
        bars: bars.map(candle => ({ candle, closedAt: new Date(Date.parse(candle.timestamp) + 6.5 * 3_600_000).toISOString() })) } } } } },
    ...over };
}
