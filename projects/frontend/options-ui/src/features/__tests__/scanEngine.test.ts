import { describe, it, expect, vi } from 'vitest';
import {
  annualizedReturnPct,
  applyFilters,
  daysToExpiration,
  pickCandidate,
  runStagedScan,
  scanReducer,
  sortOpportunities,
  type ScanDeps,
} from '../screener/scanEngine';
import {
  DEFAULT_FILTERS,
  INITIAL_SCAN_STATE,
  OFFICIAL_MC_PATHS,
  type ChainRowInput,
  type MarketBundle,
  type Opportunity,
  type ScanAction,
  type ScanState,
} from '../screener/screenerTypes';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest, type ICoreEvaluationProvider } from '../confluence/coreProvider';
import { ASOF, syntheticCandles } from './helpers';
import { evaluationCutoff, toContractSnapshot } from '../screener/scanEngine';

const EXPIRY_OK = '2026-12-18'; // 38 DTE desde 2026-11-10

function putRow(strike: number, delta: number, over: Partial<ChainRowInput> = {}): ChainRowInput {
  return {
    strike, expiration: EXPIRY_OK, optionType: 'PUT', symbol: `TEST${strike}P`,
    bid: 1.4, ask: 1.6, mid: 1.5, iv: 0.3, delta, quoteObservedAt: null, ...over,
  };
}

function bundle(symbol: string, rows?: ChainRowInput[], over: Partial<MarketBundle> = {}): MarketBundle {
  const bars = syntheticCandles();
  const spot = bars.at(-1)!.close;
  return {
    symbol,
    fetchedAt: ASOF,
    candles: { bars, timeframe: '1Day', source: 'ALPACA', asOf: ASOF },
    spot: { price: spot, source: 'TEST_FIXTURE', observedAt: '2026-11-10T20:59:00.000Z', priceBasis: 'LAST_TRADE', feed: 'TEST_FIXTURE', tradeObservedAt: '2026-11-10T20:59:00.000Z', quoteObservedAt: null, capturedAt: ASOF },
    chain: rows ?? [putRow(Math.round(spot * 0.93), -0.3), putRow(Math.round(spot * 0.95), -0.25)],
    chainSource: 'TEST_FIXTURE',
    errors: [],
    ...over,
  };
}

function opp(over: Partial<Opportunity>): Opportunity {
  return {
    id: 'x', symbol: 'AAA', strategy: 'CASH_SECURED_PUT', optionSymbol: 'o', optionType: 'PUT', strike: 100,
    expirationDate: EXPIRY_OK, dte: 38, spot: 105, spotSource: 's', spotObservedAt: ASOF, asOf: ASOF, premium: 1, premiumNetUSD: 100,
    rocAnnualizedPct: 10, delta: -0.25, iv: 0.3, confluencePct: 50, confluenceState: 'EVALUABLE', confluenceLabel: '',
    popPct: null, monteCarloStatus: 'NOT_RUN', finalist: false, contract: {} as never, results: [], ...over,
  };
}

describe('scanReducer (task 4.1)', () => {
  const run = (actions: ScanAction[], from: ScanState = INITIAL_SCAN_STATE) => actions.reduce(scanReducer, from);

  it('IDLE -> SCANNING -> COMPLETE con progreso y contadores', () => {
    let s = run([{ type: 'START', total: 4 }]);
    expect(s).toMatchObject({ status: 'SCANNING', stage: 1, total: 4, scanned: 0 });
    s = run([{ type: 'PROGRESS', scanned: 3, eligible: 2 }, { type: 'STAGE2', finalists: 2 }, { type: 'FINALIST_DONE', done: 1 }], s);
    expect(s).toMatchObject({ scanned: 3, eligible: 2, stage: 2, finalistsTotal: 2, finalistsDone: 1 });
    s = run([{ type: 'COMPLETE' }], s);
    expect(s).toMatchObject({ status: 'COMPLETE', scanned: 4, finalistsDone: 2 });
  });

  it('SCANNING -> ERROR conserva el motivo; RESET vuelve a IDLE', () => {
    const err = run([{ type: 'START', total: 2 }, { type: 'FAIL', error: 'boom' }]);
    expect(err).toMatchObject({ status: 'ERROR', error: 'boom' });
    expect(run([{ type: 'RESET' }], err)).toEqual(INITIAL_SCAN_STATE);
    expect(run([{ type: 'START', total: 1 }], err).status).toBe('SCANNING'); // reintento permitido
  });

  it('transiciones inválidas se ignoran', () => {
    expect(run([{ type: 'PROGRESS', scanned: 1, eligible: 1 }])).toEqual(INITIAL_SCAN_STATE);
    expect(run([{ type: 'COMPLETE' }])).toEqual(INITIAL_SCAN_STATE);
    const scanning = run([{ type: 'START', total: 2 }]);
    expect(run([{ type: 'START', total: 9 }], scanning)).toBe(scanning); // sin reinicio concurrente
    const done = run([{ type: 'COMPLETE' }], scanning);
    expect(run([{ type: 'PROGRESS', scanned: 1, eligible: 1 }], done)).toBe(done);
    expect(run([{ type: 'PROGRESS', scanned: 99, eligible: 0 }], scanning).scanned).toBe(2); // acotado al total
  });
});

describe('filtro analítico determinista - etapa 1 (task 4.2)', () => {
  it('DTE calendario respecto de la fecha de mercado', () => {
    expect(daysToExpiration('2026-11-10T21:00:00.000Z', '2026-12-18')).toBe(38);
    expect(daysToExpiration('2026-11-10T02:00:00.000Z', '2026-11-10')).toBe(0); // D-DTE(1): en UTC ya es 10-nov
  });

  it('RoC anualizado = prima / strike x 365 / DTE', () => {
    expect(annualizedReturnPct(1.5, 100, 38)).toBeCloseTo(14.4079, 3);
    expect(annualizedReturnPct(1, 0, 30)).toBe(0);
    expect(annualizedReturnPct(1, 100, 0)).toBe(0);
  });

  it('elige el contrato OTM de la banda de Delta 0.20–0.35 más cercano a 0.25 dentro de 30–45 DTE', () => {
    const rows = [
      putRow(90, -0.1), // delta fuera de banda
      putRow(95, -0.3),
      putRow(96, -0.26),
      putRow(97, -0.22),
      putRow(110, -0.25), // ITM para spot 105 -> descartado
      putRow(96, -0.25, { expiration: '2026-12-31' }), // 51 DTE
      putRow(96, -0.25, { expiration: '2026-11-20' }), // 10 DTE
      putRow(96, -0.25, { mid: Number.NaN }),
      { ...putRow(100, 0.25), optionType: 'CALL' as const }, // lado equivocado
    ];
    expect(pickCandidate(rows, 'CASH_SECURED_PUT', 105, ASOF)?.row.strike).toBe(96);
    expect(pickCandidate([putRow(90, -0.1)], 'CASH_SECURED_PUT', 105, ASOF)).toBeNull();
  });

  it('Covered Call usa calls OTM (strike por encima del spot)', () => {
    const calls: ChainRowInput[] = [
      { ...putRow(110, 0.27), optionType: 'CALL' },
      { ...putRow(100, 0.27), optionType: 'CALL' }, // ITM
    ];
    expect(pickCandidate(calls, 'COVERED_CALL', 105, ASOF)?.row.strike).toBe(110);
    expect(pickCandidate(calls, 'CASH_SECURED_PUT', 105, ASOF)).toBeNull();
  });

  it('frontera: DTE 30 y 45 y delta 0.20 y 0.35 son inclusivos', () => {
    const rows = [
      putRow(95, -0.2, { expiration: '2026-12-10' }), // 30 DTE
      putRow(94, -0.35, { expiration: '2026-12-25' }), // 45 DTE
    ];
    expect(pickCandidate(rows, 'CASH_SECURED_PUT', 105, ASOF)).not.toBeNull();
    expect(pickCandidate([rows[1]!], 'CASH_SECURED_PUT', 105, ASOF)).not.toBeNull();
    expect(pickCandidate([putRow(95, -0.2, { expiration: '2026-12-09' })], 'CASH_SECURED_PUT', 105, ASOF)).toBeNull(); // 29
  });
});

describe('ordenamiento multicriterio y filtros (task 4.2)', () => {
  const list = [
    opp({ symbol: 'A', confluencePct: 80, premiumNetUSD: 120, rocAnnualizedPct: 12, popPct: 70 }),
    opp({ symbol: 'B', confluencePct: 80, premiumNetUSD: 150, rocAnnualizedPct: 20, popPct: null }),
    opp({ symbol: 'C', confluencePct: 60, premiumNetUSD: 300, rocAnnualizedPct: 30, popPct: 90 }),
    opp({ symbol: 'D', confluencePct: null, confluenceState: 'NO_EVALUABLE', premiumNetUSD: 10, rocAnnualizedPct: 40, popPct: 50 }),
  ];
  const order = (keys: Parameters<typeof sortOpportunities>[1]) => sortOpportunities(list, keys).map((o) => o.symbol).join('');

  it('por confluencia (default) con desempate por criterios siguientes y nulos al final', () => {
    expect(order(['confluence', 'roc'])).toBe('BACD');
    expect(order(['confluence', 'premium'])).toBe('BACD');
    expect(order(['confluence'])).toBe('ABCD'); // empate A/B -> símbolo
  });
  it('por prima neta, RoC anualizado y PoP', () => {
    expect(order(['premium'])).toBe('CBAD');
    expect(order(['roc'])).toBe('DCBA');
    expect(order(['pop'])).toBe('CADB'); // B (sin PoP) al final
  });
  it('filtros: estrategia, confluencia mínima y rendimiento mínimo; NO_EVALUABLE no pasa como 0 %', () => {
    const f = { ...DEFAULT_FILTERS, minConfluencePct: 70, minAnnualizedPct: 15 };
    expect(applyFilters(list, f).map((o) => o.symbol)).toEqual(['B']);
    expect(applyFilters(list, { ...f, minConfluencePct: 0, minAnnualizedPct: 0 }).map((o) => o.symbol)).toEqual(['A', 'B', 'C']);
    expect(applyFilters(list, { ...f, strategy: 'COVERED_CALL', minConfluencePct: 0, minAnnualizedPct: 0 })).toEqual([]);
  });

  it('S-N1: applyFilters desacopla RoC cuando los cores activos no requieren contrato (INDICADORES vs ESTRATEGIA_PROPIA)', () => {
    const lowRoc = opp({ symbol: 'LOWROC', confluencePct: 80, rocAnnualizedPct: 2 });
    const noChain = opp({ symbol: 'NOCHAIN', confluencePct: 85, contract: null, rocAnnualizedPct: null });
    const f = { ...DEFAULT_FILTERS, minConfluencePct: 70, minAnnualizedPct: 15 };

    // Selección INDICADORES (no requiere opción en CSP): ninguno se descarta por RoC < 15
    const resIndicators = applyFilters([lowRoc, noChain], f, { enabled: ['INDICADORES'], weights: {} });
    expect(resIndicators.map((o) => o.symbol)).toEqual(['LOWROC', 'NOCHAIN']);

    // Selección ESTRATEGIA_PROPIA (requiere opción): descarta lowRoc (2 < 15)
    const resStrategy = applyFilters([lowRoc, noChain], f, { enabled: ['ESTRATEGIA_PROPIA'], weights: {} });
    expect(resStrategy.map((o) => o.symbol)).toEqual(['NOCHAIN']);
  });
});

describe('runStagedScan: escaneo escalonado y Monte Carlo solo en finalistas (task 4.1/4.2)', () => {
  const real = new LocalCoreEvaluationProvider();
  function spyProvider() {
    const calls: CoreEvaluationRequest[] = [];
    const provider: ICoreEvaluationProvider = {
      id: 'spy',
      evaluate: (req) => {
        calls.push(req);
        return real.evaluate(req);
      },
    };
    return { provider, calls };
  }
  const symbols = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'];

  function deps(provider: ICoreEvaluationProvider, extra: Partial<ScanDeps> = {}): ScanDeps {
    return {
      loadMarket: async (s) => bundle(s),
      provider,
      now: () => ASOF,
      yieldToUi: vi.fn(async () => {}),
      ...extra,
    };
  }

  it('evalúa 8 activos en tandas, y simula 10,000 trayectorias solo en <= 5 finalistas', async () => {
    const { provider, calls } = spyProvider();
    const actions: ScanAction[] = [];
    const d = deps(provider, { loadMarket: async (symbol) => {
      const loaded = bundle(symbol);
      // D-Q(a): dato sintético contractual explícito solo para este caso positivo de finalistas.
      return { ...loaded, chain: loaded.chain.map((row) => ({ ...row, quoteObservedAt: ASOF })) };
    } });
    const out = await runStagedScan(symbols, 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, d, (a) => actions.push(a));

    const stage1 = calls.filter((c) => !c.only || (!c.only.includes('MONTE_CARLO') && c.only.length > 1));
    const mc = calls.filter((c) => c.only?.length === 1 && c.only[0] === 'MONTE_CARLO');
    const iaFinalists = calls.filter((c) => c.only?.length === 1 && c.only[0] === 'IA');
    expect(stage1).toHaveLength(8);
    expect(stage1.every((c) => !c.only!.includes('MONTE_CARLO'))).toBe(true);
    expect(mc).toHaveLength(5);
    expect(iaFinalists).toHaveLength(5);
    expect(out.monteCarloRuns).toBe(5);
    expect(out.opportunities).toHaveLength(8);
    expect(out.opportunities.filter((o) => o.finalist)).toHaveLength(5);

    // Tandas de 3 activos con cesión del hilo entre tandas: 8 activos -> 3 tandas (+5 finalistas)
    expect(actions[0]).toEqual({ type: 'START', total: 8 });
    expect(actions.filter((a) => a.type === 'PROGRESS').map((a) => (a as { scanned: number }).scanned)).toEqual([3, 6, 8]);
    expect(actions.at(-1)).toEqual({ type: 'COMPLETE' });
    expect((d.yieldToUi as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3 + 5);

    // Los finalistas llevan PoP real de la simulación oficial; los demás no.
    for (const o of out.opportunities) {
      if (o.finalist) {
        expect(['PASS', 'FAIL']).toContain(o.monteCarloStatus);
        expect(o.popPct).not.toBeNull();
      } else {
        expect(o.popPct).toBeNull();
        expect(o.monteCarloStatus).toBe('NOT_RUN');
      }
    }
  });

  it('la simulación de un finalista usa las 10,000 trayectorias oficiales de C07', async () => {
    const { provider } = spyProvider();
    const out = await runStagedScan(['A1'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 }, deps(provider), () => {});
    const mc = out.opportunities[0]!.results.find((r) => r.coreId === 'MONTE_CARLO')!;
    const paths = mc.evidence.find((e) => e.observedValue === OFFICIAL_MC_PATHS);
    expect(paths, JSON.stringify(mc.evidence.map((e) => [e.metric, e.observedValue]))).toBeDefined();
  });

  it('el filtro de rendimiento mínimo reduce los finalistas antes de Monte Carlo', async () => {
    const { provider, calls } = spyProvider();
    // mid 1.5, strike ~ 100 y 38 DTE -> ~14.4 %: con mínimo 15 % no hay finalistas
    await runStagedScan(['A1', 'A2'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, deps(provider), () => {});
    expect(calls.filter((c) => c.only?.includes('MONTE_CARLO'))).toHaveLength(0);
  });

  it('activos sin cadena elegible o con error de carga se omiten con motivo y el escaneo completa', async () => {
    const { provider } = spyProvider();
    const loadMarket = async (s: string): Promise<MarketBundle> => {
      if (s === 'BAD') throw new Error('HTTP 503');
      if (s === 'NOCHAIN') return bundle(s, []);
      if (s === 'NOSPOT') return bundle(s, [], { spot: null, errors: ['Cotización spot no disponible'] });
      return bundle(s);
    };
    const actions: ScanAction[] = [];
    const out = await runStagedScan(['OK', 'BAD', 'NOCHAIN', 'NOSPOT'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 0 },
      deps(provider, { loadMarket, selection: { enabled: ['ESTRATEGIA_PROPIA', 'INSTITUCIONAL'], weights: {} } }), (a) => actions.push(a));
    expect(out.opportunities.map((o) => o.symbol)).toEqual(['OK']);
    expect(out.skipped.map((s) => s.symbol)).toEqual(['BAD', 'NOCHAIN', 'NOSPOT']);
    expect(out.skipped[0]!.reason).toContain('503');
    expect(actions.at(-1)).toEqual({ type: 'COMPLETE' });
  });

  it('un fallo inesperado del proveedor lleva el escáner a ERROR', async () => {
    const provider: ICoreEvaluationProvider = { id: 'boom', evaluate: async () => { throw new Error('provider down'); } };
    const actions: ScanAction[] = [];
    await runStagedScan(['A1'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, deps(provider), (a) => actions.push(a));
    expect(actions.at(-1)).toEqual({ type: 'FAIL', error: 'provider down' });
  });

  it('la cancelación (AbortSignal) detiene el escaneo en ERROR', async () => {
    const { provider } = spyProvider();
    const ac = new AbortController();
    ac.abort();
    const actions: ScanAction[] = [];
    await runStagedScan(['A1'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, deps(provider, { signal: ac.signal }), (a) => actions.push(a));
    expect(actions.at(-1)).toEqual({ type: 'FAIL', error: 'Escaneo cancelado' });
  });

  it('símbolos duplicados o vacíos se normalizan', async () => {
    const { provider, calls } = spyProvider();
    const out = await runStagedScan([' aapl', 'AAPL', ''], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minAnnualizedPct: 99 }, deps(provider), () => {});
    expect(out.opportunities).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });
});

describe('D1-b R-DTE y R-COORD: corte único y convención UTC', () => {
  const noCores = { enabled: [], weights: {} } as const;
  const inert: ICoreEvaluationProvider = { id: 'D1B_NO_VOTES', evaluate: vi.fn(async () => []) };
  const cutoff = '2026-11-10T02:00:00.000Z';
  function d1bBundleAt(symbol: string, rows: ChainRowInput[], asOf: string): MarketBundle {
    return bundle(symbol, rows, {
      fetchedAt: asOf,
      candles: { bars: syntheticCandles(260, asOf), timeframe: '1Day', source: 'ALPACA', asOf },
      spot: { ...bundle(symbol).spot!, price: 105, observedAt: asOf, tradeObservedAt: asOf, capturedAt: asOf },
    });
  }

  it.each([
    ['2026-11-09T21:00:00.000Z', 31],
    ['2026-11-10T02:00:00.000Z', 30],
    ['2026-11-10T05:00:00.000Z', 30],
  ])('R-DTE: tres cortes, %s muestra y calcula DTE %i UTC', async (asOf, dte) => {
    const out = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: inert, selection: noCores, now: () => asOf, yieldToUi: async () => {},
      loadMarket: async () => d1bBundleAt('TEST', [putRow(100, -0.25, { expiration: '2026-12-10' })], asOf),
    }, () => {});
    expect(out.opportunities[0]?.dte).toBe(dte);
    expect(daysToExpiration(asOf, '2026-12-10')).toBe(dte);
    expect(out.opportunities[0]?.asOf).toBe(asOf);
  });

  it.each([
    ['2026-12-09', 29, false], ['2026-12-10', 30, true],
    ['2026-12-25', 45, true], ['2026-12-26', 46, false],
  ])('R-DTE: vencimiento %s, DTE %i y elegibilidad %s', (expiry, dte, accepted) => {
    expect(daysToExpiration(cutoff, expiry)).toBe(dte);
    expect(pickCandidate([putRow(100, -0.25, { expiration: expiry })], 'CASH_SECURED_PUT', 105, cutoff) !== null).toBe(accepted);
  });

  it('AAA/BBB: DTE visible, ROC manual antes/después e inversión de orden conservando comparador', async () => {
    // Oráculos documentales anteriores: nunca se obtienen llamando a daysToExpiration o al ROC nuevo.
    const before = [
      opp({ symbol: 'AAA', dte: 31, rocAnnualizedPct: 23.5483870968 }),
      opp({ symbol: 'BBB', dte: 32, rocAnnualizedPct: 23.5539062500 }),
    ];
    const out = await runStagedScan(['AAA', 'BBB'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: inert, selection: noCores, now: () => cutoff, yieldToUi: async () => {},
      loadMarket: async (symbol) => d1bBundleAt(symbol, [putRow(100, -0.25, {
        symbol: `${symbol}_PUT`, expiration: symbol === 'AAA' ? '2026-12-10' : '2026-12-11',
        mid: symbol === 'AAA' ? 2 : 2.065, bid: symbol === 'AAA' ? 1.99 : 2.06, ask: symbol === 'AAA' ? 2.01 : 2.07,
        quoteObservedAt: cutoff,
      })], cutoff),
    }, () => {});
    const [aaa, bbb] = out.opportunities;
    expect(aaa?.dte).toBe(30); expect(bbb?.dte).toBe(31);
    expect(aaa?.rocAnnualizedPct).toBeCloseTo(24.3333333333, 8);
    expect(bbb?.rocAnnualizedPct).toBeCloseTo(24.3137096774, 8);
    expect(sortOpportunities(before, ['roc']).map((o) => o.symbol)).toEqual(['BBB', 'AAA']);
    expect(sortOpportunities(out.opportunities, ['roc']).map((o) => o.symbol)).toEqual(['AAA', 'BBB']);
    expect(sortOpportunities(before, ['dte']).map((o) => o.symbol)).toEqual(['BBB', 'AAA']);
    expect(sortOpportunities(out.opportunities, ['dte']).map((o) => o.symbol)).toEqual(['BBB', 'AAA']);
    expect(out.monteCarloRuns).toBe(0);
  });

  it('R-DTE: cortes distintos producen empate DTE30 y desempate por símbolo, sin cambiar el comparador', () => {
    const before = [opp({ symbol: 'BBB', dte: 31 }), opp({ symbol: 'AAA', dte: 30 })];
    const after = [
      opp({ symbol: 'BBB', dte: daysToExpiration('2026-11-10T00:00:01Z', '2026-12-10') }),
      opp({ symbol: 'AAA', dte: daysToExpiration('2026-11-09T23:59:59Z', '2026-12-09') }),
    ];
    expect(after.map((o) => o.dte)).toEqual([30, 30]);
    expect(sortOpportunities(before, ['dte']).map((o) => o.symbol)).toEqual(['BBB', 'AAA']);
    expect(sortOpportunities(after, ['dte']).map((o) => o.symbol)).toEqual(['AAA', 'BBB']);
  });

  it('R-COORD1: fija el máximo de reloj tras cargas/fetchedAt una vez; histórico no consulta reloj', () => {
    const now = vi.fn(() => '2026-11-10T21:00:10.000Z');
    expect(evaluationCutoff('2026-11-10T21:00:00.000Z', now)).toBe('2026-11-10T21:00:10.000Z');
    expect(now).toHaveBeenCalledTimes(1);
    expect(evaluationCutoff('2026-11-10T21:00:20.000Z', now)).toBe('2026-11-10T21:00:20.000Z');
    const historicalClock = vi.fn(() => '2026-12-10T00:00:00Z');
    expect(evaluationCutoff(ASOF, historicalClock, cutoff)).toBe(cutoff);
    expect(historicalClock).not.toHaveBeenCalled();
  });

  it('D-Q(a): null contractual permanece null aunque se pase fetchedAt heredado', () => {
    expect(toContractSnapshot(putRow(100, -0.25), 'TEST', ASOF).observedAt).toBeNull();
    const dated = putRow(100, -0.25, { quoteObservedAt: cutoff });
    expect(toContractSnapshot(dated, 'TEST', ASOF).observedAt).toBe(cutoff);
  });

  it('R-COORD1/7: carga feeds para CSP sola, conserva cuenta por símbolo y no adelanta por fecha de feed', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const now = vi.fn(() => '2026-11-10T21:00:10.000Z');
    const loadSupplementary = vi.fn(async () => ({ supplementary: {}, observedAt: ['2026-11-10T21:00:12.000Z'],
      feedDiagnostics: { FUNDAMENTAL: { status: 'OK', source: 'TEST', observedAt: '2026-11-10T21:00:12.000Z' } } }));
    const accountBySymbol = vi.fn(() => null);
    const out = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: { id: 'D1B_CAPTURE', evaluate: async (request) => { calls.push(request); return []; } },
      selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: { ESTRATEGIA_PROPIA: 3 } },
      loadMarket: async () => bundle('TEST'), loadSupplementary, accountBySymbol, now, yieldToUi: async () => {},
    }, () => {});
    expect(loadSupplementary).toHaveBeenCalledTimes(1); expect(now).toHaveBeenCalledTimes(1);
    expect(accountBySymbol).toHaveBeenCalledWith('TEST');
    expect(calls[0]?.only).toEqual(['ESTRATEGIA_PROPIA']);
    expect(calls[0]?.asOf).toBe('2026-11-10T21:00:10.000Z');
    expect(calls[0]?.feedDiagnostics?.FUNDAMENTAL?.observedAt).toBe('2026-11-10T21:00:12.000Z');
    expect(out.opportunities[0]?.asOf).toBe('2026-11-10T21:00:10.000Z');
    expect(out.monteCarloRuns).toBe(0);
  });

  it('R-DTE: finaliza elegibilidad en toda la cadena tras medianoche sin repetir consultas', async () => {
    const early = '2026-11-09T23:59:59.000Z', late = '2026-11-10T00:00:01.000Z';
    const row = putRow(100, -0.25, { expiration: '2026-12-25' }); //46→45
    const market = vi.fn(async () => d1bBundleAt('TEST', [row], early));
    expect(pickCandidate([row], 'CASH_SECURED_PUT', 105, early)).toBeNull();
    const out = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: inert, selection: noCores, loadMarket: market, now: () => late, yieldToUi: async () => {},
    }, () => {});
    expect(market).toHaveBeenCalledTimes(1);
    expect(out.opportunities[0]?.dte).toBe(45);
  });

  it('cambio de candidato al corte: no reutiliza el feed institucional de otro contrato ni repite la carga', async () => {
    const calls: CoreEvaluationRequest[] = [];
    const general = { fixture: 'fundamental-general' }, institutional = { fixture: 'contrato-anterior' };
    const feeds = vi.fn(async (..._args: Parameters<NonNullable<ScanDeps['loadSupplementary']>>) => ({ supplementary: { FUNDAMENTAL: general, INSTITUCIONAL: institutional }, observedAt: [] }));
    const out = await runStagedScan(['TEST'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: { id: 'D1B_CAPTURE', evaluate: async (request) => { calls.push(request); return []; } },
      selection: { enabled: ['FUNDAMENTAL', 'INSTITUCIONAL'], weights: {} }, loadSupplementary: feeds,
      loadMarket: async () => d1bBundleAt('TEST', [
        putRow(100, -0.25, { symbol: 'OLD', expiration: '2026-12-09' }),
        putRow(99, -0.30, { symbol: 'NEW', expiration: '2026-12-25' }),
      ], '2026-11-09T23:59:59Z'),
      now: () => '2026-11-10T00:00:01Z', yieldToUi: async () => {},
    }, () => {});
    expect(feeds).toHaveBeenCalledTimes(1);
    expect(feeds.mock.calls[0]?.[1]?.symbol).toBe('OLD');
    expect(out.opportunities[0]?.optionSymbol).toBe('NEW');
    expect(out.opportunities[0]?.dte).toBe(45);
    expect(calls[0]?.supplementary).toEqual({ FUNDAMENTAL: general });
    expect(calls[0]?.feedDiagnostics?.INSTITUCIONAL).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'INVALID_DATA' });
  });

  it('R-COORD4: cadena incompleta/desconocida no acredita ausencia exhaustiva y conserva causa', async () => {
    const out = await runStagedScan(['PARTIAL', 'UNKNOWN', 'UNAVAILABLE'], 'CASH_SECURED_PUT', DEFAULT_FILTERS, {
      provider: inert, selection: noCores, now: () => ASOF, yieldToUi: async () => {},
      loadMarket: async (symbol) => bundle(symbol, [], symbol === 'UNAVAILABLE'
        ? { chainUnavailable: { reasonCode: 'RATE_LIMITED', provider: 'TEST', retryAt: null, message: 'fixture quota' } }
        : { chainCoverage: { status: symbol === 'PARTIAL' ? 'INCOMPLETE' : 'UNKNOWN', reason: symbol === 'PARTIAL' ? 'RANGE_EXCEEDED' : 'NOT_DECLARED', provider: 'TEST', expirationFrom: '2026-12-09', expirationTo: '2026-12-26', contractsReceived: 0, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 } }),
    }, () => {});
    expect(out.opportunities).toHaveLength(0);
    expect(out.skipped[0]?.reason).toContain('no exhaustiva');
    expect(out.skipped[0]?.reason).toContain('fuera del rango');
    expect(out.skipped[1]?.reason).toContain('desconocida');
    expect(out.skipped[2]?.reason).toContain('RATE_LIMITED');
  });
});
