/**
 * «Configurar» de Estrategia propia con rendimiento mínimo CSP, DTE y Delta. Los predeterminados reproducen exactamente el
 * análisis anterior; los valores editados llegan al evaluador (EP-04/EP-05) y a la selección de contratos con la misma banda.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { STRATEGY_PROPIA_DEFAULT_BANDS } from '@sixseven/quant-core/cores';
import type { CoreResultDTO } from '@sixseven/contracts';
import { ASOF, baseRequest, bundleFixture, putRowFixture } from './helpers';
import { accountFor, feedsFor, now } from './matrizFixtures';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { CoreThresholdsProvider, useCoreThresholds, type CoreThresholdsState } from '../confluence/CoreThresholdsContext';
import { DEFAULT_CORE_THRESHOLDS, FORM_KEYS, validateThresholds, type CoreThresholdConfig } from '../confluence/coreThresholds';
import { pickCandidate, runStagedScan } from '../screener/scanEngine';
import { preliminaryExpirationRange } from '../screener/marketLoader';
import { supplementaryFromFeeds } from '../screener/feedAdapter';
import {
  DEFAULT_FILTERS, DEFAULT_STRATEGY_BANDS, DELTA_MAX, DELTA_MIN, DTE_MAX, DTE_MIN, describeBands, formatDelta, strategyBandsFrom,
  type ChainRowInput, type StrategyBands,
} from '../screener/screenerTypes';

afterEach(cleanup);

const ANALYTIC = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'] as const;
const CALL_OPTION = { symbol: 'AAPL261218C00120000', optionType: 'CALL', strike: 120, expirationDate: '2026-12-18', bid: 1.4, ask: 1.6, mid: 1.5,
  iv: 0.3, delta: 0.25, source: 'TEST_FIXTURE', observedAt: '2026-11-10T20:59:00.000Z' };
type Strategy = 'CASH_SECURED_PUT' | 'COVERED_CALL';
const run = async (coreConfig?: CoreThresholdConfig, strategy: Strategy = 'CASH_SECURED_PUT', optionOver: Record<string, unknown> = {}) => {
  const adapted = supplementaryFromFeeds(feedsFor('AAPL'));
  const request = baseRequest({ strategy, only: [...ANALYTIC], supplementary: adapted.supplementary, feedDiagnostics: adapted.feedDiagnostics,
    accountEvidence: accountFor('AAPL', strategy), ...(coreConfig ? { coreConfig } : {}) } as never);
  if (strategy === 'COVERED_CALL') (request as { option: unknown }).option = { ...CALL_OPTION, ...optionOver };
  else if (Object.keys(optionOver).length) (request as { option: unknown }).option = { ...(request.option as object), ...optionOver };
  return new LocalCoreEvaluationProvider().evaluate(request);
};
const byCore = (rs: CoreResultDTO[]) => Object.fromEntries(rs.map((r) => [r.coreId, r])) as Record<string, CoreResultDTO>;
const ev = (r: CoreResultDTO, metric: string) => r.evidence.find((e) => e.metric === metric);
const clean = (d: CoreResultDTO) => JSON.stringify({ ...d, limitations: d.limitations.filter((l) => !/Umbrales modificados/.test(l)),
  evidence: d.evidence.filter((e) => e.metric !== 'POLICY.userModified') });
const changedCores = (base: CoreResultDTO[], rs: CoreResultDTO[]) => rs.filter((d) => clean(d) !== clean(base.find((b) => b.coreId === d.coreId)!)).map((d) => d.coreId);
const outcome = (rs: CoreResultDTO[], metric: string) => ev(byCore(rs).ESTRATEGIA_PROPIA!, metric)?.interpretation;

describe('predeterminados y contrato', () => {
  it('los predeterminados son los del evaluador (DTE 30–45, |Delta| 0.20–0.35) y la UI usa esa misma fuente', () => {
    expect(STRATEGY_PROPIA_DEFAULT_BANDS).toEqual({ dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 });
    expect(DEFAULT_CORE_THRESHOLDS.ESTRATEGIA_PROPIA).toEqual({ cspMinAnnualizedReturn: 0.1, dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 });
    expect([DTE_MIN, DTE_MAX, DELTA_MIN, DELTA_MAX]).toEqual([30, 45, 0.2, 0.35]);
    expect(DEFAULT_STRATEGY_BANDS).toEqual({ dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 });
    expect(strategyBandsFrom(undefined)).toEqual(DEFAULT_STRATEGY_BANDS);
    expect(FORM_KEYS.ESTRATEGIA_PROPIA).toEqual(['cspMinAnnualizedReturn', 'dteMin', 'dteMax', 'deltaMin', 'deltaMax']);
    expect(describeBands(DEFAULT_STRATEGY_BANDS)).toBe('30–45 DTE con |Delta| 0.20–0.35'); // el texto histórico de los mensajes
    expect(formatDelta(0.2)).toBe('0.20');
    expect(formatDelta(0.255)).toBe('0.255');
  });

  it('la evidencia del evaluador con los predeterminados es la de siempre, para PUT y para CALL (signo propio de cada tipo)', async () => {
    const csp = byCore(await run());
    expect(ev(csp.ESTRATEGIA_PROPIA!, 'EP-04.dte')!.thresholdValue).toBe('[30,45] calendar UTC days');
    expect(ev(csp.ESTRATEGIA_PROPIA!, 'EP-05.deltaUnitLong')!.thresholdValue).toBe('[-0.35,-0.20]');
    const cc = byCore(await run(undefined, 'COVERED_CALL'));
    expect(ev(cc.ESTRATEGIA_PROPIA!, 'EP-05.deltaUnitLong')!.thresholdValue).toBe('[0.20,0.35]');
    expect(ev(cc.ESTRATEGIA_PROPIA!, 'EP-05.deltaUnitLong')!.interpretation).toBe('PASS'); // CALL con delta +0.25
  });

  it('analizar sin configurar y con los predeterminados explícitos produce resultados idénticos (CSP y CC), sin marca', async () => {
    for (const strategy of ['CASH_SECURED_PUT', 'COVERED_CALL'] as const) {
      const base = await run(undefined, strategy);
      const explicit = await run({ ESTRATEGIA_PROPIA: { ...DEFAULT_CORE_THRESHOLDS.ESTRATEGIA_PROPIA } }, strategy);
      expect(explicit.map((d) => JSON.stringify(d)), strategy).toEqual(base.map((d) => JSON.stringify(d)));
      expect(base.some((d) => ev(d, 'POLICY.userModified')), strategy).toBe(false);
    }
  });
});

describe('efecto en el evaluador', () => {
  it('DTE: el contrato (38 DTE) cumple EP-04 con la banda por defecto y deja de cumplirla al mover la banda; solo cambia este core', async () => {
    const base = await run();
    expect(outcome(base, 'EP-04.dte')).toBe('PASS');
    expect(ev(byCore(base).ESTRATEGIA_PROPIA!, 'EP-04.dte')!.observedValue).toBe(38);
    for (const [cfg, expected] of [[{ dteMax: 35 }, 'FAIL'], [{ dteMin: 40 }, 'FAIL'], [{ dteMin: 36, dteMax: 40 }, 'PASS'], [{ dteMin: 38, dteMax: 38 }, 'PASS']] as const) {
      const rs = await run({ ESTRATEGIA_PROPIA: cfg });
      expect(outcome(rs, 'EP-04.dte'), JSON.stringify(cfg)).toBe(expected);
      expect(changedCores(base, rs), JSON.stringify(cfg)).toEqual(['ESTRATEGIA_PROPIA']);
    }
    const custom = byCore(await run({ ESTRATEGIA_PROPIA: { dteMin: 36, dteMax: 40 } }));
    expect(ev(custom.ESTRATEGIA_PROPIA!, 'EP-04.dte')!.thresholdValue).toBe('[36,40] calendar UTC days');
    expect(ev(custom.ESTRATEGIA_PROPIA!, 'POLICY.userModified')).toBeDefined();
  });

  it('Delta en PUT: la magnitud configurada se aplica con signo negativo', async () => {
    const base = await run();
    expect(outcome(base, 'EP-05.deltaUnitLong')).toBe('PASS'); // delta -0.25
    for (const [cfg, expected] of [[{ deltaMin: 0.3 }, 'FAIL'], [{ deltaMax: 0.22 }, 'FAIL'], [{ deltaMin: 0.24, deltaMax: 0.26 }, 'PASS']] as const) {
      const rs = await run({ ESTRATEGIA_PROPIA: cfg });
      expect(outcome(rs, 'EP-05.deltaUnitLong'), JSON.stringify(cfg)).toBe(expected);
      expect(changedCores(base, rs), JSON.stringify(cfg)).toEqual(['ESTRATEGIA_PROPIA']);
    }
    const custom = byCore(await run({ ESTRATEGIA_PROPIA: { deltaMin: 0.24, deltaMax: 0.26 } }));
    expect(ev(custom.ESTRATEGIA_PROPIA!, 'EP-05.deltaUnitLong')!.thresholdValue).toBe('[-0.26,-0.24]');
    // El signo no se confunde: un PUT con delta positivo nunca cumple, tampoco con una banda configurada.
    expect(outcome(await run({ ESTRATEGIA_PROPIA: { deltaMin: 0.2, deltaMax: 0.35 } }, 'CASH_SECURED_PUT', { delta: 0.25 }), 'EP-05.deltaUnitLong')).toBe('FAIL');
  });

  it('Delta en CALL: la banda se aplica en positivo y un CALL con delta negativo no cumple', async () => {
    const base = await run(undefined, 'COVERED_CALL');
    expect(outcome(base, 'EP-05.deltaUnitLong')).toBe('PASS'); // +0.25
    const narrow = await run({ ESTRATEGIA_PROPIA: { deltaMin: 0.3, deltaMax: 0.4 } }, 'COVERED_CALL');
    expect(outcome(narrow, 'EP-05.deltaUnitLong')).toBe('FAIL');
    expect(ev(byCore(narrow).ESTRATEGIA_PROPIA!, 'EP-05.deltaUnitLong')!.thresholdValue).toBe('[0.3,0.4]');
    expect(changedCores(base, narrow)).toEqual(['ESTRATEGIA_PROPIA']);
    const wide = await run({ ESTRATEGIA_PROPIA: { deltaMin: 0.2, deltaMax: 0.35 } }, 'COVERED_CALL', { delta: -0.25 });
    expect(outcome(wide, 'EP-05.deltaUnitLong')).toBe('FAIL');
  });

  it('el rendimiento mínimo CSP sigue funcionando junto con las bandas', async () => {
    const rs = await run({ ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.2, dteMin: 36, dteMax: 40 } });
    expect(outcome(rs, 'EP-09.annualizedReturn')).toBe('FAIL');
    expect(outcome(rs, 'EP-04.dte')).toBe('PASS');
  });

  it('restaurar los valores devuelve exactamente los resultados originales', async () => {
    const base = await run();
    const modified = await run({ ESTRATEGIA_PROPIA: { dteMin: 36, dteMax: 40, deltaMin: 0.3, deltaMax: 0.4, cspMinAnnualizedReturn: 0.2 } });
    expect(changedCores(base, modified)).toEqual(['ESTRATEGIA_PROPIA']);
    expect((await run(undefined)).map((d) => JSON.stringify(d))).toEqual(base.map((d) => JSON.stringify(d)));
  });

  it('configuraciones inválidas enviadas directamente: el core las rechaza (UNAVAILABLE), nunca producen PASS', async () => {
    const invalid: Array<Record<string, number>> = [
      { dteMin: 50 }, { dteMax: 10 }, { dteMin: -5 }, { dteMax: 2.5 }, { deltaMin: 0.5 }, { deltaMax: 0.1 }, { deltaMin: 0 }, { deltaMax: 1.5 },
      { dteMin: Number.NaN }, { deltaMax: Number.POSITIVE_INFINITY },
    ];
    for (const cfg of invalid) {
      const ep = byCore(await run({ ESTRATEGIA_PROPIA: cfg } as never)).ESTRATEGIA_PROPIA!;
      expect(ep.status, JSON.stringify(cfg)).toBe('UNAVAILABLE');
      expect(ep.status).not.toBe('PASS');
    }
  });
});

describe('validación del formulario', () => {
  it('rangos, enteros y relación mínimo ≤ máximo, con los predeterminados para el campo ausente', () => {
    const v = (values: Record<string, number>) => validateThresholds('ESTRATEGIA_PROPIA', values);
    expect(v({ ...DEFAULT_CORE_THRESHOLDS.ESTRATEGIA_PROPIA })).toEqual([]);
    expect(v({ dteMin: 50 }).map((i) => i.field)).toEqual(['dteMax']);       // 50 > 45 por defecto
    expect(v({ dteMax: 20 }).map((i) => i.field)).toEqual(['dteMax']);       // 30 > 20 por defecto
    expect(v({ dteMin: 20, dteMax: 25 })).toEqual([]);
    expect(v({ dteMin: 0 }).map((i) => i.field)).toContain('dteMin');
    expect(v({ dteMax: 366 }).map((i) => i.field)).toContain('dteMax');
    expect(v({ dteMin: 30.5 }).map((i) => i.field)).toContain('dteMin');
    expect(v({ deltaMin: 0.4 }).map((i) => i.field)).toEqual(['deltaMax']);  // 0.4 > 0.35 por defecto
    expect(v({ deltaMax: 0.1 }).map((i) => i.field)).toEqual(['deltaMax']);
    expect(v({ deltaMin: 0.01 }).map((i) => i.field)).toContain('deltaMin');
    expect(v({ deltaMax: 0.99 }).map((i) => i.field)).toContain('deltaMax');
    expect(v({ deltaMin: Number.NaN }).map((i) => i.field)).toContain('deltaMin');
    expect(v({ dteMax: Number.POSITIVE_INFINITY }).map((i) => i.field)).toContain('dteMax');
    expect(v({ deltaMin: 0.2, deltaMax: 0.2 })).toEqual([]);                 // mínimo = máximo es válido
  });
});

describe('selección de contratos coherente con la banda', () => {
  const spot = 115.77;
  const row = (expiration: string, strike: number, delta: number, type: 'PUT' | 'CALL' = 'PUT'): ChainRowInput =>
    ({ ...putRowFixture(strike, delta, { expiration }), optionType: type, symbol: `AAPL${expiration.slice(2).replace(/-/g, '')}${type === 'PUT' ? 'P' : 'C'}${String(strike * 1000).padStart(8, '0')}` });
  const chain = [row('2026-12-04', 110, -0.25), row('2026-12-18', 108, -0.25), row('2027-01-15', 105, -0.25)]; // 24, 38 y 66 DTE
  const pick = (rows: ChainRowInput[], bands?: StrategyBands, strategy: Strategy = 'CASH_SECURED_PUT') =>
    pickCandidate(rows, strategy, spot, ASOF, { requireStrategyPropiaBands: true, ...(bands ? { bands } : {}) })?.row.expiration;

  it('sin banda configurada se elige como antes (la de 38 DTE); con banda se elige dentro de ella', () => {
    expect(pick(chain)).toBe('2026-12-18');
    expect(pick(chain, { dteMin: 60, dteMax: 70, deltaMin: 0.2, deltaMax: 0.35 })).toBe('2027-01-15');
    expect(pick(chain, { dteMin: 20, dteMax: 30, deltaMin: 0.2, deltaMax: 0.35 })).toBe('2026-12-04');
    expect(pick(chain, { dteMin: 100, dteMax: 120, deltaMin: 0.2, deltaMax: 0.35 })).toBeUndefined();
  });
  it('Delta: la banda se compara en magnitud para PUT y CALL', () => {
    const puts = [row('2026-12-18', 108, -0.25), row('2026-12-18', 100, -0.15)];
    expect(pickCandidate(puts, 'CASH_SECURED_PUT', spot, ASOF, { requireStrategyPropiaBands: true })?.row.strike).toBe(108);
    expect(pickCandidate(puts, 'CASH_SECURED_PUT', spot, ASOF, { requireStrategyPropiaBands: true, bands: { dteMin: 30, dteMax: 45, deltaMin: 0.1, deltaMax: 0.18 } })?.row.strike).toBe(100);
    const calls = [row('2026-12-18', 120, 0.25, 'CALL'), row('2026-12-18', 125, 0.15, 'CALL')];
    expect(pickCandidate(calls, 'COVERED_CALL', spot, ASOF, { requireStrategyPropiaBands: true })?.row.strike).toBe(120);
    expect(pickCandidate(calls, 'COVERED_CALL', spot, ASOF, { requireStrategyPropiaBands: true, bands: { dteMin: 30, dteMax: 45, deltaMin: 0.1, deltaMax: 0.18 } })?.row.strike).toBe(125);
  });
  it('el rango de vencimientos que pide la carga sigue la banda DTE (y por defecto es el de siempre)', () => {
    expect(preliminaryExpirationRange('2026-11-10T21:00:00.000Z')).toEqual({ reference: '2026-11-10', from: '2026-12-09', to: '2026-12-26' });
    expect(preliminaryExpirationRange('2026-11-10T21:00:00.000Z', { dteMin: 20, dteMax: 60 })).toEqual({ reference: '2026-11-10', from: '2026-11-29', to: '2027-01-10' });
  });
  it('el escaneo (Modo 1) usa la banda configurada y su mensaje de descarte la nombra', async () => {
    const far = bundleFixture('AAPL', { chain: [row('2027-01-15', 105, -0.25)] });
    const scan = (coreConfig?: CoreThresholdConfig) => runStagedScan(['AAPL'], 'CASH_SECURED_PUT', { ...DEFAULT_FILTERS, minConfluencePct: 0 },
      { loadMarket: async () => far, provider: new LocalCoreEvaluationProvider(), selection: { enabled: ['ESTRATEGIA_PROPIA'], weights: {} }, maxFinalists: 5, now, asOf: ASOF,
        ...(coreConfig ? { coreConfig } : {}) } as never, () => undefined);
    const byDefault = await scan();
    expect(byDefault.opportunities).toHaveLength(0);
    expect(byDefault.skipped[0]!.reason).toContain('Sin contrato en 30–45 DTE con |Delta| 0.20–0.35');
    const configured = await scan({ ESTRATEGIA_PROPIA: { dteMin: 60, dteMax: 70 } });
    expect(configured.opportunities).toHaveLength(1);
    expect(configured.opportunities[0]!.optionSymbol).toBe(far.chain[0]!.symbol);
    const none = await scan({ ESTRATEGIA_PROPIA: { dteMin: 10, dteMax: 20 } });
    expect(none.skipped[0]!.reason).toContain('Sin contrato en 10–20 DTE con |Delta| 0.20–0.35');
  }, 60000);
});

// ---- formulario
let latest: CoreThresholdsState | null = null;
const Harness: React.FC = () => { const t = useCoreThresholds(); latest = t; return <ConfluenceToggles results={[]} thresholds={t} />; };
const open = () => { fireEvent.click(screen.getByTestId('configure-ESTRATEGIA_PROPIA')); return screen.getByRole('dialog'); };
const field = (d: HTMLElement, key: string) => within(within(d).getByTestId(`threshold-field-${key}`)).getByRole('spinbutton') as HTMLInputElement;
const setField = (d: HTMLElement, key: string, v: string) => fireEvent.change(field(d, key), { target: { value: v } });
const click = (d: HTMLElement, name: string) => fireEvent.click(within(d).getByRole('button', { name }));
const alertOf = (d: HTMLElement, key: string) => within(within(d).getByTestId(`threshold-field-${key}`)).getByRole('alert').textContent;

describe('formulario de Estrategia propia', () => {
  it('tres grupos y cinco campos con los predeterminados exactos', () => {
    render(<CoreThresholdsProvider><Harness /></CoreThresholdsProvider>);
    const dialog = open();
    expect(within(dialog).getAllByTestId(/^threshold-field-/)).toHaveLength(5);
    expect([...dialog.querySelectorAll('legend')].map((l) => l.textContent)).toEqual(['Rentabilidad', 'DTE', 'Delta']);
    for (const [key, value] of Object.entries({ cspMinAnnualizedReturn: 0.1, dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 })) expect(Number(field(dialog, key).value), key).toBe(value);
    for (const key of FORM_KEYS.ESTRATEGIA_PROPIA) expect(within(dialog).getByTestId(`threshold-hint-${key}`).textContent!.length).toBeGreaterThan(10);
  });

  it('valores inválidos: mensaje claro en el campo, el diálogo sigue abierto y no se aplica nada', () => {
    render(<CoreThresholdsProvider><Harness /></CoreThresholdsProvider>);
    const dialog = open();
    setField(dialog, 'dteMin', '50'); click(dialog, 'Guardar');
    expect(alertOf(dialog, 'dteMax')).toBe('El DTE mínimo no puede superar al máximo.');
    setField(dialog, 'dteMin', '30'); setField(dialog, 'deltaMin', '0.4'); click(dialog, 'Guardar');
    expect(alertOf(dialog, 'deltaMax')).toBe('El Delta mínimo no puede superar al máximo.');
    setField(dialog, 'deltaMin', '0.2'); setField(dialog, 'dteMax', '-1'); click(dialog, 'Guardar');
    expect(alertOf(dialog, 'dteMax')).toMatch(/entre 1 y 365/);
    setField(dialog, 'dteMax', '45'); setField(dialog, 'deltaMax', ''); click(dialog, 'Guardar');
    expect(alertOf(dialog, 'deltaMax')).toBe('Introduce un número.');
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(latest?.config).toBeUndefined();
  });

  it('guardar publica solo lo cambiado; cancelar conserva lo anterior; restablecer recupera los predeterminados exactos', () => {
    render(<CoreThresholdsProvider><Harness /></CoreThresholdsProvider>);
    let dialog = open();
    setField(dialog, 'dteMin', '35'); setField(dialog, 'dteMax', '50'); setField(dialog, 'deltaMin', '0.25'); setField(dialog, 'cspMinAnnualizedReturn', '0.15');
    click(dialog, 'Guardar');
    expect(latest?.config).toEqual({ ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.15, dteMin: 35, dteMax: 50, deltaMin: 0.25 } });
    expect(screen.getByTestId('thresholds-modified-ESTRATEGIA_PROPIA')).toBeDefined();
    dialog = open();
    setField(dialog, 'dteMin', '31'); click(dialog, 'Cancelar');
    expect(latest?.config).toEqual({ ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.15, dteMin: 35, dteMax: 50, deltaMin: 0.25 } });
    dialog = open();
    expect(field(dialog, 'dteMin').value).toBe('35');
    click(dialog, 'Restablecer valores predeterminados');
    for (const [key, value] of Object.entries({ cspMinAnnualizedReturn: 0.1, dteMin: 30, dteMax: 45, deltaMin: 0.2, deltaMax: 0.35 })) expect(Number(field(dialog, key).value), key).toBe(value);
    click(dialog, 'Guardar');
    expect(latest?.config).toBeUndefined();
    expect(screen.queryByTestId('thresholds-modified-ESTRATEGIA_PROPIA')).toBeNull();
  });

  it('los pesos y la confluencia no cambian al configurar', () => {
    render(<CoreThresholdsProvider><Harness /></CoreThresholdsProvider>);
    fireEvent.change(screen.getByLabelText('Peso Estrategia propia'), { target: { value: '2.5' } });
    const dialog = open();
    setField(dialog, 'dteMax', '60'); click(dialog, 'Guardar');
    expect((screen.getByLabelText('Peso Estrategia propia') as HTMLInputElement).value).toBe('2.5');
    expect((screen.getByLabelText('Peso Monte Carlo (PoP)') as HTMLInputElement).value).toBe('1');
    expect((screen.getByLabelText('Activar Estrategia propia') as HTMLInputElement).checked).toBe(true);
  });
});
