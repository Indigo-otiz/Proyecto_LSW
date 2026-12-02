import { describe, expect, it } from 'vitest';
import { BacktestResultSchema } from '@sixseven/contracts';
import { simulateHistoricalPosition } from '../../projects/packages/quant-core/src/backtesting/position.js';
import { listEntryContracts } from '../../projects/packages/quant-core/src/backtesting/entryContracts.js';
import { sessionAsOf, thirdFriday, isThirdFriday } from '../../projects/packages/quant-core/src/backtesting/calendar.js';
import { deterministicUuid } from '../../projects/packages/quant-core/src/backtesting/identity.js';
import { realizedVolatility } from '../../projects/packages/quant-core/src/backtesting/volatility.js';
import { Market, gridStep, syntheticStrikes } from '../../projects/packages/quant-core/src/backtesting/market.js';
import { estimatePremium, impliedVolatility } from '../../projects/packages/quant-core/src/backtesting/pricing.js';
import { contract, makeDataset, weekdays } from './fixtures.js';

const ENTRY = '2026-07-01';
const FROM = '2026-04-01';
const TO = '2026-09-30';

function ok<T extends { status: string }>(result: T): Extract<T, { status: 'OK' }> {
  if (result.status !== 'OK') throw new Error(`Se esperaba OK: ${JSON.stringify(result)}`);
  return result as Extract<T, { status: 'OK' }>;
}

describe('Calendario, identidad y volatilidad', () => {
  it('BKT-03-A corte a las 16:00 de Nueva York en horario de verano y estándar', () => {
    expect(sessionAsOf('2026-07-01')).toBe('2026-07-01T20:00:00.000Z');
    expect(sessionAsOf('2026-01-15')).toBe('2026-01-15T21:00:00.000Z');
    expect(sessionAsOf('2026-03-09')).toBe('2026-03-09T20:00:00.000Z'); // día siguiente al cambio de marzo
    expect(sessionAsOf('2026-11-02')).toBe('2026-11-02T21:00:00.000Z'); // día siguiente al cambio de noviembre
  });

  it('calcula terceros viernes', () => {
    expect(thirdFriday(2026, 8)).toBe('2026-08-21');
    expect(thirdFriday(2025, 2)).toBe('2025-02-21');
    expect(isThirdFriday('2026-08-21')).toBe(true);
    expect(isThirdFriday('2026-08-28')).toBe(false);
  });

  it('deriva un UUID versión 8 válido y determinista', () => {
    const id = deterministicUuid('AAPL|PUT|205|2026-08-20|2026-07-01');
    expect(id).toBe(deterministicUuid('AAPL|PUT|205|2026-08-20|2026-07-01'));
    expect(id).not.toBe(deterministicUuid('AAPL|PUT|205|2026-08-20|2026-07-02'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('volatilidad realizada: cero con rendimientos constantes y null sin historia', () => {
    expect(realizedVolatility([100, 101, 102.01, 103.0301], 3)).toBeCloseTo(0, 10);
    expect(realizedVolatility([100, 101], 3)).toBeNull();
  });

  it('la vista causal no expone velas posteriores a D', () => {
    const c = contract('PUT', 205, '2026-08-20', { '2026-07-10': 2.5 });
    const market = new Market(makeDataset({ from: FROM, to: TO, contracts: [c] }));
    const entry = market.sessionOnOrAfter(ENTRY)!;
    expect(market.hasRecentBar(c.contractSymbol, entry)).toBe(false);
    expect(market.optionCloseOn(c.contractSymbol, entry)).toBeUndefined();
    expect(market.hasRecentBar(c.contractSymbol, market.sessionOnOrAfter('2026-07-10')!)).toBe(true);
  });
});

describe('BKT-05 y BKT-28 lista de contratos de entrada', () => {
  const exp1 = '2026-07-31';
  const exp2 = '2026-08-21';
  const dataset = makeDataset({
    from: FROM,
    to: TO,
    base: 200,
    closes: { [ENTRY]: 200 },
    contracts: [
      contract('CALL', 210, exp1, { [ENTRY]: 2.1 }),
      contract('CALL', 220, exp1, { '2026-06-26': 0.6 }),
      contract('CALL', 215, exp2, { [ENTRY]: 2.4 }),
      contract('CALL', 230, exp2, { [ENTRY]: 0.9 }),
      contract('CALL', 255, exp2, { [ENTRY]: 0.15 }),
      contract('CALL', 270, exp2, { [ENTRY]: 0.05 }),
      contract('CALL', 225, exp2, { '2026-07-03': 1.1 }),
      contract('CALL', 240, exp2, { '2026-05-01': 0.4 }),
      contract('CALL', 195, exp2, { [ENTRY]: 9 }),
      contract('CALL', 220, '2026-11-20', { [ENTRY]: 4 }),
    ],
  });

  it('BKT-05-A lista vencimientos hasta 120 días, solo OTM, con precio real y sugerencia por vencimiento', () => {
    const list = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: ENTRY }, dataset));
    expect(list.hasOptionHistory).toBe(true);
    expect(list.expirations.map((e) => e.expiration)).toEqual([exp1, exp2]);
    const first = list.expirations[0]!;
    expect(first.strikes.map((s) => [s.strike, s.hasRealPrice])).toEqual([[210, true], [220, false]]);
    expect(first.strikes.find((s) => s.strike === 220)!.premiumSource).toBe('ESTIMATED');
    for (const exp of list.expirations) expect(exp.suggestedStrike).not.toBeNull();
    expect(list.expirations.flatMap((e) => e.strikes).every((s) => s.strike > 200)).toBe(true);
  });

  it('BKT-05-B excluye contratos sin vela en las 10 sesiones previas o con primera vela posterior', () => {
    const list = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: ENTRY }, dataset));
    const strikes = list.expirations.find((e) => e.expiration === exp2)!.strikes.map((s) => s.strike);
    expect(strikes).not.toContain(225); // primera vela después de la entrada
    expect(strikes).not.toContain(240); // última vela muy anterior
  });

  it('BKT-05-C excluye strikes fuera de la banda del cierre de D', () => {
    const strikes = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: ENTRY }, dataset)).expirations.flatMap((e) => e.strikes.map((s) => s.strike));
    expect(strikes).toContain(255);
    expect(strikes).not.toContain(270);
  });

  it('BKT-28-A y BKT-28-B malla sintética por tramo del cierre', () => {
    expect(gridStep(212.4)).toBe(2.5);
    expect(gridStep(250)).toBe(5);
    expect(gridStep(24.99)).toBe(0.5);
    expect(gridStep(25)).toBe(1);
    expect(syntheticStrikes('PUT', 212.4, 0.3).every((s) => s % 2.5 === 0 && s < 212.4)).toBe(true);
    const synthetic = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, premiumPolicy: 'ESTIMATED_ONLY' }, makeDataset({ from: FROM, to: TO, closes: { [ENTRY]: 212.4 } })));
    expect(synthetic.hasOptionHistory).toBe(false);
    expect(synthetic.expirations.every((e) => isThirdFriday(e.expiration))).toBe(true);
    expect(synthetic.expirations.flatMap((e) => e.strikes).every((s) => s.syntheticContract && s.strike % 2.5 === 0 && s.premiumSource === 'ESTIMATED')).toBe(true);
  });
});

const csp205 = (bars: Record<string, number>, expiration = '2026-08-20') => contract('PUT', 205, expiration, bars);

describe('BKT-06 a BKT-13 posición única', () => {
  it('BKT-06-A prima real y BKT-10-A expira sin valor con +320', () => {
    const dataset = makeDataset({ from: FROM, to: TO, closes: { '2026-08-20': 224.23 }, contracts: [csp205({ [ENTRY]: 3.2 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 }, dataset));
    expect(result.summary.premiumSource).toBe('REAL');
    expect(result.summary.exitReason).toBe('EXPIRED');
    expect(result.summary.totalPnl).toBeCloseTo(320, 9);
    expect(result.summary.outcome).toBe('WIN');
    // BKT-13-A y BKT-13-B: 50 días naturales, colateral 20 500.
    expect(result.summary.calendarDays).toBe(50);
    expect(result.summary.collateral).toBe(20_500);
    expect(result.summary.returnOnCollateralPct).toBeCloseTo(1.561, 3);
    expect(result.summary.annualizedReturnPct).toBeCloseTo(11.3951, 3);
    expect(result.summary.breakEven).toBeCloseTo(201.8, 9);
    expect(BacktestResultSchema.safeParse(result).success).toBe(true);
  });

  it('BKT-06-B estima la prima sin vela de entrada y BKT-06-C la rechaza con REAL_ONLY', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ '2026-06-30': 3.1 }), contract('PUT', 200, '2026-08-20', { [ENTRY]: 1.9 })] });
    const request = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 } as const;
    expect(ok(simulateHistoricalPosition(request, dataset)).summary.premiumSource).toBe('ESTIMATED');
    const realOnly = simulateHistoricalPosition({ ...request, premiumPolicy: 'REAL_ONLY' }, dataset);
    expect(realOnly).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'NO_REAL_PREMIUM' });
  });

  it('BKT-07-A delta null con causa si la implícita no tiene solución, y BKT-10-B asignación con −10', () => {
    const dataset = makeDataset({
      from: FROM,
      to: TO,
      closes: { [ENTRY]: 212, '2026-08-20': 214.5 },
      contracts: [contract('PUT', 220, '2026-08-20', { [ENTRY]: 5.4 }), contract('PUT', 200, '2026-08-20', { [ENTRY]: 1.5 })],
    });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 220 }, dataset));
    expect(result.summary.entryDelta).toBeNull();
    expect(result.summary.entryDeltaReason).toBe('IMPLIED_VOLATILITY_NO_SOLUTION');
    expect(result.diagnostics.ivFailures).toBeGreaterThan(0);
    expect(result.summary.exitReason).toBe('ASSIGNED');
    expect(result.summary.totalPnl).toBeCloseTo(-10, 9);
    expect(result.summary.effectiveCostPerShare).toBeCloseTo(214.6, 9);
  });

  it('BKT-08-A valora sin vela con la última volatilidad implícita del contrato', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ [ENTRY]: 3.2 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 }, dataset));
    const market = new Market(dataset);
    const entry = market.sessionOnOrAfter(ENTRY)!;
    const point = (i: number) => ({ symbol: 'AAPL', optionType: 'PUT' as const, strike: 205, expiration: '2026-08-20', date: market.sessions[i]!, spot: market.close(i), riskFreeRate: 0.04 });
    const iv = impliedVolatility(point(entry), 3.2)!;
    const next = result.daily[1]!;
    expect(next.optionValueSource).toBe('ESTIMATED');
    expect(next.optionValue).toBeCloseTo(estimatePremium(point(entry + 1), iv)!, 9);
  });

  it('BKT-09-A recompra por objetivo con +160', () => {
    const bars: Record<string, number> = { [ENTRY]: 3 };
    for (const d of weekdays('2026-07-02', '2026-07-14')) bars[d] = 2.8;
    bars['2026-07-15'] = 1.4;
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205(bars)] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205, takeProfit: 0.5 }, dataset));
    expect(result.summary.exitReason).toBe('TAKE_PROFIT');
    expect(result.summary.exitSession).toBe('2026-07-15');
    expect(result.summary.totalPnl).toBeCloseTo(160, 9);
    expect(result.markers.at(-1)!.type).toBe('POSITION_CLOSED');
  });

  it('BKT-09-B cierra en la fecha de cierre anticipado', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ [ENTRY]: 3.2, '2026-08-07': 1.9 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205, exitDate: '2026-08-07' }, dataset));
    expect(result.summary.exitReason).toBe('EXIT_DATE');
    expect(result.summary.exitSession).toBe('2026-08-07');
    expect(result.summary.buybackCost).toBeCloseTo(190, 9);
    expect(result.summary.totalPnl).toBeCloseTo(130, 9);
  });

  const ccDataset = (finalClose: number) =>
    makeDataset({ from: FROM, to: TO, closes: { [ENTRY]: 210, '2026-08-21': finalClose }, contracts: [contract('CALL', 230, '2026-08-21', { [ENTRY]: 3.5 })] });
  const ccRequest = { symbol: 'AAPL', strategy: 'COVERED_CALL', entryDate: ENTRY, expiration: '2026-08-21', strike: 230 } as const;

  it('BKT-11-A CC asignada con desglose a mercado y BKT-11-C comparación', () => {
    const result = ok(simulateHistoricalPosition(ccRequest, ccDataset(236)));
    expect(result.summary.exitReason).toBe('ASSIGNED');
    expect(result.summary.optionPnl).toBeCloseTo(-250, 9);
    expect(result.summary.stockPnl).toBeCloseTo(2600, 9);
    expect(result.summary.totalPnl).toBeCloseTo(2350, 9);
    expect(result.summary.holdOnlyPnl).toBeCloseTo(2600, 9);
    expect(result.summary.collateral).toBe(21_000);
  });

  it('BKT-11-B CC expirada con −150', () => {
    const result = ok(simulateHistoricalPosition(ccRequest, ccDataset(205)));
    expect(result.summary.exitReason).toBe('EXPIRED');
    expect([result.summary.optionPnl, result.summary.stockPnl, result.summary.totalPnl]).toEqual([350, -500, -150]);
  });

  it('BKT-12-A serie diaria completa y BKT-14-A marcadores de la posición', () => {
    const result = ok(simulateHistoricalPosition(ccRequest, ccDataset(236)));
    expect(result.daily.map((r) => r.date)).toEqual(weekdays(ENTRY, '2026-08-21'));
    expect(result.daily.at(-1)!.totalPnl).toBeCloseTo(result.summary.totalPnl, 9);
    expect(result.markers.map((m) => m.type)).toEqual(['POSITION_OPENED', 'POSITION_ASSIGNED']);
    expect(result.markers.map((m) => m.date)).toEqual([ENTRY, '2026-08-21']);
    expect(result.candles.length).toBeGreaterThan(result.daily.length);
    expect(result.levels).toEqual({ strike: 230, breakEven: 210 - 3.5 });
  });

  it('BKT-03-B entrada en día sin sesión pasa a la siguiente', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ '2026-07-06': 3 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: '2026-07-04', expiration: '2026-08-20', strike: 205 }, dataset));
    expect(result.summary.entrySession).toBe('2026-07-06');
  });

  it('BKT-13-B sin ganancia ni pérdida es neutral', () => {
    const dataset = makeDataset({ from: FROM, to: TO, closes: { '2026-08-20': 205 - 3.2 }, contracts: [csp205({ [ENTRY]: 3.2 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 }, dataset));
    expect(result.summary.outcome).toBe('NEUTRAL');
  });
});

describe('Disponibilidad, historia y precedencia', () => {
  const witness = contract('PUT', 200, '2026-08-20', { [ENTRY]: 1.5 });
  const base = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 } as const;

  it('BKT-01-D rechaza contratos no disponibles o a más de 120 días', () => {
    const far = contract('PUT', 205, '2026-11-20', { [ENTRY]: 6 });
    const dataset = makeDataset({ from: FROM, to: '2026-12-31', contracts: [witness, far] });
    expect(simulateHistoricalPosition(base, dataset)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'CONTRACT_NOT_AVAILABLE' });
    expect(simulateHistoricalPosition({ ...base, expiration: '2026-11-20' }, dataset)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'CONTRACT_NOT_AVAILABLE' });
  });

  it('BKT-29-A sin historia y REAL_ONLY informa NO_OPTION_HISTORY en lista y simulación', () => {
    const dataset = makeDataset({ from: FROM, to: TO });
    expect(listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, premiumPolicy: 'REAL_ONLY' }, dataset)).toMatchObject({ reasonCode: 'NO_OPTION_HISTORY' });
    expect(simulateHistoricalPosition({ ...base, premiumPolicy: 'REAL_ONLY' }, dataset)).toMatchObject({ reasonCode: 'NO_OPTION_HISTORY' });
  });

  it('BKT-29-B sin historia y con estimación ofrece y acepta solo la malla sintética', () => {
    const dataset = makeDataset({ from: FROM, to: TO, closes: { [ENTRY]: 212.4 } });
    const list = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY }, dataset));
    expect(list.hasOptionHistory).toBe(false);
    const offGrid = simulateHistoricalPosition({ ...base, expiration: '2026-08-21', strike: 206.3 }, dataset);
    expect(offGrid).toMatchObject({ reasonCode: 'CONTRACT_NOT_AVAILABLE' });
    const onGrid = ok(simulateHistoricalPosition({ ...base, expiration: '2026-08-21', strike: 205 }, dataset));
    expect(onGrid.contract.syntheticContract).toBe(true);
  });

  it('BKT-28-C una operación sintética sigue estimada aunque empiece la historia', () => {
    const later = contract('PUT', 205, '2026-08-21', { '2026-07-20': 2.2, '2026-07-21': 2.1 });
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [later] });
    const result = ok(simulateHistoricalPosition({ ...base, expiration: '2026-08-21' }, dataset));
    expect(result.contract.syntheticContract).toBe(true);
    expect(result.daily.slice(0, -1).every((r) => r.optionValueSource === 'ESTIMATED')).toBe(true);
  });

  it('BKT-28-D con ESTIMATED_ONLY rechaza strikes fuera de malla o vencimientos que no son tercer viernes', () => {
    const dataset = makeDataset({ from: FROM, to: TO, closes: { [ENTRY]: 212.4 } });
    expect(simulateHistoricalPosition({ ...base, premiumPolicy: 'ESTIMATED_ONLY', expiration: '2026-08-21', strike: 206.3 }, dataset)).toMatchObject({ reasonCode: 'CONTRACT_NOT_AVAILABLE' });
    expect(simulateHistoricalPosition({ ...base, premiumPolicy: 'ESTIMATED_ONLY', expiration: '2026-08-20', strike: 205 }, dataset)).toMatchObject({ reasonCode: 'CONTRACT_NOT_AVAILABLE' });
  });

  it('BKT-15-A hueco de 9 días en la serie responde DATA_INCOMPLETE', () => {
    const skip = weekdays('2026-07-20', '2026-07-28');
    const dataset = makeDataset({ from: FROM, to: TO, skip, contracts: [csp205({ [ENTRY]: 3.2 })] });
    expect(simulateHistoricalPosition(base, dataset)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE' });
  });

  it('BKT-04-A determinismo y BKT-02-B metadatos actuales sin efecto', () => {
    const c = csp205({ [ENTRY]: 3.2 });
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [c] });
    const first = simulateHistoricalPosition(base, dataset);
    expect(simulateHistoricalPosition(base, dataset)).toEqual(first);
    const withCurrent = { ...dataset, contracts: dataset.contracts.map((x) => ({ ...x, open_interest: 99_999, close_price: 50, close_price_date: '2026-11-20' })) };
    expect(simulateHistoricalPosition(base, withCurrent)).toEqual(first);
  });

  it('el futuro alterado no cambia los valores hasta D (motor)', () => {
    const c = csp205({ [ENTRY]: 3.2, '2026-07-08': 2.6, '2026-08-03': 1.2 });
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [c] });
    const altered = {
      ...dataset,
      underlying: dataset.underlying.map((b) => (b.date > '2026-07-15' ? { ...b, close: b.close * 0.8, low: b.low * 0.8 } : b)),
      optionBars: { [c.contractSymbol]: dataset.optionBars[c.contractSymbol]!.map((b) => (b.date > '2026-07-15' ? { ...b, close: 9 } : b)) },
    };
    const a = ok(simulateHistoricalPosition(base, dataset));
    const b = ok(simulateHistoricalPosition(base, altered));
    const upTo = (rows: typeof a.daily) => rows.filter((r) => r.date <= '2026-07-15');
    expect(upTo(b.daily)).toEqual(upTo(a.daily));
    expect(b.summary.premiumPerShare).toBe(a.summary.premiumPerShare);
  });
});

describe('Verificaciones adicionales de las tareas 3.3, 3.6 y 3.9', () => {
  it('BKT-27-D un contrato fuera de la banda de D no cuenta como historia de D', () => {
    const outOfBand = contract('PUT', 120, '2026-08-20', { '2026-06-29': 0.05, [ENTRY]: 0.05 });
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [outOfBand] });
    const list = ok(listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY }, dataset));
    expect(list.hasOptionHistory).toBe(false);
  });

  it('BKT-09 con REAL_ONLY y cierre en fecha sin vela usa el último precio real desfasado', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ [ENTRY]: 3.2, '2026-08-05': 2 })] });
    const result = ok(simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205, exitDate: '2026-08-07', premiumPolicy: 'REAL_ONLY' }, dataset));
    expect(result.summary.exitReason).toBe('EXIT_DATE');
    expect(result.daily.at(-1)!.stale).toBe(true);
    expect(result.summary.buybackCost).toBeCloseTo(200, 9);
    expect(result.diagnostics.staleValuations).toBeGreaterThan(0);
  });

  it('el inputId determinista valida con z.uuid()', async () => {
    const { UuidSchema } = await import('@sixseven/contracts/common');
    expect(UuidSchema.safeParse(deterministicUuid('AAPL|PUT|205|2026-08-20|2026-07-01')).success).toBe(true);
  });
});

describe('Equivalencia del adaptador de pricing', () => {
  it('la delta rápida coincide con calculateEuropeanOptionGreeks', async () => {
    const { calculateEuropeanOptionGreeks } = await import('../../projects/packages/quant-core/src/greeks/calculateEuropeanOptionGreeks.js');
    const { estimateDelta } = await import('../../projects/packages/quant-core/src/backtesting/pricing.js');
    for (const [optionType, strike] of [['PUT', 200], ['PUT', 220], ['CALL', 230], ['CALL', 205]] as const) {
      const point = { symbol: 'AAPL', optionType, strike, expiration: '2025-03-21', date: '2025-02-10', spot: 212, riskFreeRate: 0.04 };
      const official = calculateEuropeanOptionGreeks({ modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0', valuation: {
        inputId: '10000000-0000-4000-8000-000000000001',
        contract: { contractId: '10000000-0000-4000-8000-000000000002', underlyingSymbol: 'AAPL', optionType, exerciseStyle: 'EUROPEAN', strike, expirationAt: sessionAsOf('2025-03-21'), multiplier: 100, currency: 'USD' },
        spot: 212, valuationAt: sessionAsOf('2025-02-10'), volatilityAnnual: 0.27, riskFreeRateAnnual: 0.04, dividendYieldAnnual: 0,
      } } as never);
      if ('category' in official || official.result.availability !== 'AVAILABLE' || official.result.value.delta.availability !== 'AVAILABLE') throw new Error('delta oficial no disponible');
      expect(estimateDelta(point, 0.27)).toBeCloseTo(official.result.value.delta.value, 12);
    }
  });
});

describe('Correcciones del verify (W1, W2, W4, S1, S6)', () => {
  const base = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 } as const;

  it('W1 sin velas hasta el vencimiento no liquida, aunque haya cierre anticipado', () => {
    const dataset = makeDataset({ from: FROM, to: '2026-08-18', contracts: [csp205({ [ENTRY]: 3.2 })] });
    expect(simulateHistoricalPosition({ ...base, exitDate: '2026-08-18' }, dataset)).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE', details: { lastSession: '2026-08-18' } });
  });

  it('W2 un hueco durante la tenencia precede a NO_OPTION_HISTORY y a CONTRACT_NOT_AVAILABLE', () => {
    const skip = weekdays('2026-07-20', '2026-07-28');
    const noHistory = makeDataset({ from: FROM, to: TO, skip });
    expect(simulateHistoricalPosition({ ...base, premiumPolicy: 'REAL_ONLY' }, noHistory)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(simulateHistoricalPosition({ ...base, premiumPolicy: 'ESTIMATED_ONLY', expiration: '2026-08-21', strike: 206.3 }, noHistory)).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, premiumPolicy: 'REAL_ONLY' }, makeDataset({ from: FROM, to: TO, skip: weekdays('2026-06-15', '2026-06-23') }))).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
  });

  it('S1 el objetivo de recompra se mide sobre la prima cobrada después del deslizamiento', () => {
    const bars: Record<string, number> = { [ENTRY]: 3 };
    for (const d of weekdays('2026-07-02', '2026-07-14')) bars[d] = 2.5;
    bars['2026-07-15'] = 1.25; // recompra 1.45 > 0.5 × 2.80
    bars['2026-07-16'] = 1.2; // recompra 1.40 = 0.5 × 2.80
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205(bars)] });
    const result = ok(simulateHistoricalPosition({ ...base, takeProfit: 0.5, slippagePerShare: 0.2 }, dataset));
    expect(result.summary.exitReason).toBe('TAKE_PROFIT');
    expect(result.summary.exitSession).toBe('2026-07-16');
  });

  it('S6 la fila de liquidación sigue la procedencia de la serie', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [csp205({ '2026-06-30': 3 }), contract('PUT', 200, '2026-08-20', { [ENTRY]: 1.5 })] });
    const result = ok(simulateHistoricalPosition(base, dataset));
    expect(result.summary.premiumSource).toBe('ESTIMATED');
    expect(result.daily.at(-1)!.optionValueSource).toBe('ESTIMATED');
  });

  it('W4 declara el vencimiento festivo y la volatilidad alta en limitations', () => {
    const holiday = makeDataset({ from: '2024-10-01', to: '2025-06-30', skip: ['2025-04-18'] });
    const settled = ok(simulateHistoricalPosition({ ...base, entryDate: '2025-03-10', expiration: '2025-04-18', strike: 205, premiumPolicy: 'ESTIMATED_ONLY' }, holiday));
    expect(settled.summary.exitSession).toBe('2025-04-17');
    expect(settled.limitations.some((l) => l.includes('festivo'))).toBe(true);
    const wild = makeDataset({ from: FROM, to: TO, closes: Object.fromEntries(weekdays('2026-05-01', ENTRY).map((d, i) => [d, i % 2 === 0 ? 212 : 180])) });
    const volatile = ok(simulateHistoricalPosition({ ...base, expiration: '2026-08-21', strike: 160, premiumPolicy: 'ESTIMATED_ONLY' }, wild));
    expect(volatile.limitations.some((l) => l.includes('80 %'))).toBe(true);
  });
});
