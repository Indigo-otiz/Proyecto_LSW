import { afterEach, describe, expect, it, vi } from 'vitest';
import { BacktestAutoResultSchema, type BacktestAutoRequestInput } from '@sixseven/contracts';
import { runAutomaticBacktest } from '../../projects/packages/quant-core/src/backtesting/automatic.js';
import * as pricing from '../../projects/packages/quant-core/src/backtesting/pricing.js';
import { contract, makeDataset, weekdays } from './fixtures.js';

afterEach(() => vi.restoreAllMocks());

function ok<T extends { status: string }>(result: T): Extract<T, { status: 'OK' }> {
  if (result.status !== 'OK') throw new Error(`Se esperaba OK: ${JSON.stringify(result)}`);
  return result as Extract<T, { status: 'OK' }>;
}

const FROM = '2024-01-01';
const TO = '2026-01-30';
const noFilter = { enabled: false, cores: ['TECNICO', 'INDICADORES'], weights: {}, thresholdPct: 60 } as const;
const synthetic: BacktestAutoRequestInput = {
  symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-01-01', end: '2025-12-31', premiumPolicy: 'ESTIMATED_ONLY', confluence: noFilter,
};

describe('BKT-20 y BKT-21 recorrido y selección', () => {
  it('BKT-20-A una posición a la vez: la siguiente evaluación es la sesión posterior al vencimiento', async () => {
    const result = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: FROM, to: TO })));
    expect(result.trades.length).toBeGreaterThan(3);
    expect(result.trades[0]!).toMatchObject({ entryDate: '2025-01-07', expiration: '2025-02-21' });
    // Se evalúa desde 2025-02-24, pero el primer tercer viernes en [30, 45] días es 2025-04-18 (desde 2025-03-04).
    expect(result.trades[1]!.entryDate).toBe('2025-03-04');
    for (let k = 1; k < result.trades.length; k++) expect(result.trades[k]!.entryDate > result.trades[k - 1]!.exitSession).toBe(true);
    expect(BacktestAutoResultSchema.safeParse(result).success).toBe(true);
  });

  it('BKT-20-C no abre operaciones que vencen después de end', async () => {
    const result = ok(await runAutomaticBacktest({ ...synthetic, end: '2025-03-31' }, makeDataset({ from: FROM, to: TO })));
    expect(result.trades.every((t) => t.expiration <= '2025-03-31')).toBe(true);
  });

  it('BKT-21-A/B selecciona dentro de las bandas y no abre sin candidato', async () => {
    const result = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: FROM, to: TO })));
    for (const t of result.trades) {
      expect(t.entryDelta!).toBeGreaterThanOrEqual(-0.35);
      expect(t.entryDelta!).toBeLessThanOrEqual(-0.2);
    }
    const none = ok(await runAutomaticBacktest({ ...synthetic, deltaMin: -0.999, deltaMax: -0.995 }, makeDataset({ from: FROM, to: TO })));
    expect(none.trades).toEqual([]);
  });

  it('BKT-21-C y BKT-20-B el futuro alterado no cambia selecciones ni liquidaciones hasta D', async () => {
    const D = '2025-06-30';
    const base = makeDataset({ from: FROM, to: TO });
    const altered = { ...base, underlying: base.underlying.map((b) => (b.date > D ? { ...b, close: b.close * 1.4, high: b.high * 1.4, open: b.open * 1.4, low: b.low * 1.4 } : b)) };
    const a = ok(await runAutomaticBacktest(synthetic, base));
    const b = ok(await runAutomaticBacktest(synthetic, altered));
    const upTo = (trades: typeof a.trades) => trades.filter((t) => t.exitSession <= D);
    expect(upTo(b.trades)).toEqual(upTo(a.trades));
    expect(upTo(a.trades).length).toBeGreaterThan(0);
  });
});

describe('BKT-22 señal de los cores', () => {
  const withCores = (thresholdPct: number, cores: BacktestAutoRequestInput['confluence'] extends infer C ? C extends { cores?: infer K } ? K : never : never = ['TECNICO', 'INDICADORES']) =>
    ({ ...synthetic, end: '2025-06-30', confluence: { enabled: true, cores, weights: { TECNICO: 1, INDICADORES: 1 }, thresholdPct } }) as BacktestAutoRequestInput;

  it('BKT-22-A/B solo abre con confluencia >= umbral y emite SIGNAL_GENERATED con el mismo tradeId', async () => {
    const result = ok(await runAutomaticBacktest(withCores(0), makeDataset({ from: FROM, to: TO })));
    expect(result.trades.length).toBeGreaterThan(0);
    for (const t of result.trades) {
      expect(t.confluencePct).not.toBeNull();
      const signal = result.markers.find((m) => m.type === 'SIGNAL_GENERATED' && m.tradeId === t.tradeId);
      const opened = result.markers.find((m) => m.type === 'POSITION_OPENED' && m.tradeId === t.tradeId);
      expect(signal?.date).toBe(t.entryDate);
      expect(opened?.date).toBe(t.entryDate);
    }
    const strict = ok(await runAutomaticBacktest(withCores(60), makeDataset({ from: FROM, to: TO })));
    expect(strict.trades.every((t) => t.confluencePct! >= 60)).toBe(true);
    expect(strict.limitations.some((l) => l.includes('TECNICO en PASS'))).toBe(true);
  });

  it('BKT-22-C excluye y declara los cores sin historia', async () => {
    const result = ok(await runAutomaticBacktest(withCores(0, ['TECNICO', 'NOTICIAS']), makeDataset({ from: FROM, to: TO })));
    expect(result.appliedParameters).toMatchObject({ activeCores: ['TECNICO'], excludedCores: ['NOTICIAS'] });
    expect(result.limitations.some((l) => l.includes('NOTICIAS'))).toBe(true);
  });
});

describe('BKT-23 y BKT-24 operaciones y resumen', () => {
  const realRequest: BacktestAutoRequestInput = {
    symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-10', end: '2025-05-30', premiumPolicy: 'REAL_ONLY',
    confluence: noFilter, deltaMin: -0.9, deltaMax: -0.05,
  };
  const twoTrades = (secondClose: number) => makeDataset({
    from: FROM, to: TO, base: 230,
    closes: { '2025-02-10': 230, '2025-03-21': 225, '2025-04-01': 230, '2025-05-16': secondClose },
    contracts: [contract('PUT', 220, '2025-03-21', { '2025-02-10': 3.5 }), contract('PUT', 220, '2025-05-16', { '2025-04-01': 3.5 })],
  });

  it('BKT-23-B, BKT-23-A y BKT-24-A: +350 y −650, total −300 y −1.3636 %', async () => {
    const result = ok(await runAutomaticBacktest(realRequest, twoTrades(210)));
    expect(result.trades.map((t) => [t.entryDate, t.exitReason, t.totalPnl])).toEqual([
      ['2025-02-10', 'EXPIRED', 350],
      ['2025-04-01', 'ASSIGNED', -650],
    ]);
    expect(result.summary).toMatchObject({ trades: 2, wins: 1, losses: 1, neutral: 0, winRatePct: 50, totalPnl: -300, maxCollateral: 22_000 });
    expect(result.summary.totalReturnPct).toBeCloseTo(-1.3636, 4);
    expect(result.limitations.some((l) => l.includes('bandas de DTE o delta distintas'))).toBe(true); // BKT-19-C
  });

  it('BKT-24-B sin operaciones: totales en cero y porcentajes null', async () => {
    const result = ok(await runAutomaticBacktest({ ...realRequest, deltaMin: -0.999, deltaMax: -0.995 }, twoTrades(210)));
    expect(result.summary).toMatchObject({ trades: 0, wins: 0, losses: 0, totalPnl: 0, winRatePct: null, totalReturnPct: null, maxCollateral: null });
  });

  it('BKT-23-C una operación que no puede calcularse vuelve UNAVAILABLE toda la ejecución', async () => {
    const original = pricing.estimatePremium;
    vi.spyOn(pricing, 'estimatePremium').mockImplementation((point, vol) => (point.date >= '2025-01-20' ? null : original(point, vol)));
    const result = await runAutomaticBacktest(synthetic, makeDataset({ from: FROM, to: TO }));
    expect(result).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'DATA_INCOMPLETE', details: { entrySession: '2025-01-07' } });
  });
});

describe('BKT-27 historia de opciones en el modo automático', () => {
  const base: BacktestAutoRequestInput = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-01-01', end: '2025-06-30', confluence: noFilter };

  it('BKT-27-A REAL_ONLY sin ningún día con historia responde NO_OPTION_HISTORY', async () => {
    expect(await runAutomaticBacktest({ ...base, premiumPolicy: 'REAL_ONLY' }, makeDataset({ from: FROM, to: TO }))).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY' });
  });

  it('BKT-27-G REAL_OR_ESTIMATED sin ningún día con historia responde OK con todo sintético', async () => {
    const result = ok(await runAutomaticBacktest({ ...base, premiumPolicy: 'REAL_OR_ESTIMATED' }, makeDataset({ from: FROM, to: TO })));
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades.every((t) => t.syntheticContract && t.premiumSource === 'ESTIMATED')).toBe(true);
    expect(result.diagnostics.firstDateWithOptionHistory).toBeNull();
    expect(result.diagnostics.daysWithoutOptionHistory).toBe(result.summary.sessionsEvaluated);
    expect(result.limitations.some((l) => l.includes('Ningún día de la ventana tuvo historia'))).toBe(true);
  });

  const lateHistory = () => makeDataset({
    from: FROM, to: TO, base: 230, closes: { '2025-04-07': 230 },
    contracts: [contract('PUT', 220, '2025-05-16', { '2025-04-07': 3.5 })],
  });

  it('BKT-27-B la mitad sin historia usa universo sintético declarado', async () => {
    const result = ok(await runAutomaticBacktest({ ...base, premiumPolicy: 'REAL_OR_ESTIMATED', deltaMin: -0.9, deltaMax: -0.05 }, lateHistory()));
    expect(result.diagnostics.daysWithoutOptionHistory).toBeGreaterThan(0);
    expect(result.trades.some((t) => t.syntheticContract)).toBe(true);
    expect(result.trades.filter((t) => t.syntheticContract).every((t) => t.premiumSource === 'ESTIMATED')).toBe(true);
  });

  it('BKT-27-C REAL_ONLY con historia parcial responde OK, cuenta los días y da la primera fecha', async () => {
    const result = ok(await runAutomaticBacktest({ ...base, premiumPolicy: 'REAL_ONLY', deltaMin: -0.9, deltaMax: -0.05 }, lateHistory()));
    expect(result.diagnostics.firstDateWithOptionHistory).toBe('2025-04-07');
    expect(result.diagnostics.daysWithoutOptionHistory).toBeGreaterThan(0);
    expect(result.trades.map((t) => t.entryDate)).toEqual(['2025-04-07']);
  });
});

describe('Correcciones del verify (W3, S4)', () => {
  it('BKT-20-B alterar cierres y velas de contratos después de D no cambia entradas ni marcadores hasta D', async () => {
    const D = '2025-04-30';
    const contracts = [];
    for (const exp of ['2025-03-21', '2025-04-17', '2025-05-16', '2025-06-20', '2025-07-18', '2025-08-15']) {
      for (const strike of [200, 205, 210, 215, 220, 225]) contracts.push(contract('PUT', strike, exp, Object.fromEntries(weekdays('2025-01-02', exp).map((d) => [d, 1 + (strike - 195) / 10]))));
    }
    const base = makeDataset({ from: FROM, to: TO, base: 230, contracts });
    const altered = {
      ...base,
      underlying: base.underlying.map((b) => (b.date > D ? { ...b, close: b.close * 1.3, high: b.high * 1.3, open: b.open * 1.3, low: b.low * 1.3 } : b)),
      optionBars: Object.fromEntries(Object.entries(base.optionBars).map(([s, list]) => [s, list.map((b) => (b.date > D ? { ...b, close: b.close * 3 } : b))])),
    };
    const request = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-02-03', end: '2025-07-31', premiumPolicy: 'REAL_ONLY', confluence: noFilter, deltaMin: -0.9, deltaMax: -0.02 } as const;
    const a = ok(await runAutomaticBacktest(request, base));
    const b = ok(await runAutomaticBacktest(request, altered));
    const entries = (r: typeof a) => r.trades.filter((t) => t.entryDate <= D).map(({ entryDate, expiration, strike, premiumPerShare, premiumSource, entryDelta, contractSymbol }) => ({ entryDate, expiration, strike, premiumPerShare, premiumSource, entryDelta, contractSymbol }));
    expect(entries(a).length).toBeGreaterThan(1);
    expect(entries(b)).toEqual(entries(a));
    expect(b.markers.filter((m) => m.date <= D)).toEqual(a.markers.filter((m) => m.date <= D));
  });

  it('S4 avisa cuando el filtro activo no tiene cores con historia', async () => {
    const result = ok(await runAutomaticBacktest({ ...synthetic, end: '2025-04-30', confluence: { enabled: true, cores: ['NOTICIAS'], weights: { NOTICIAS: 1 }, thresholdPct: 60 } }, makeDataset({ from: FROM, to: TO })));
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.limitations.some((l) => l.includes('ninguno de sus cores tiene historia'))).toBe(true);
  });
});
