import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';

vi.mock('lightweight-charts', async () => (await import('./mockLightweightCharts')).lightweightChartsMock);

import { AppProvider } from '../../context/AppContext';
import { defaultApiClient } from '../../services/api';
import { LocalCoreEvaluationProvider, type CoreEvaluationRequest } from '../confluence/coreProvider';
import { StrategyRecommenderMode3 } from '../screener/StrategyRecommenderMode3';
import { ASOF, bundleFixture } from './helpers';

/** Respuestas de `fetch` SINTÉTICAS (fixtures de prueba): no provienen de ningún backend ni broker. */
type Reply = { cents: number; src?: string };
let replies: Record<string, Reply> = {};
let pending: Record<string, ((r: Response) => void)[]> = {};
let deferred = new Set<string>();
let positions: unknown[] = [];

const cashResponse = (id: string, r: Reply) =>
  new Response(JSON.stringify({ success: true, data: { accountId: id, broker: 'ALPACA', accountNumber: 'X', totalCashCents: r.cents, reservedCollateralCents: 0, availableFreeCashCents: r.cents, ...(r.src ? { cashSource: r.src } : {}) } }), { status: 200 });

beforeEach(() => {
  localStorage.clear();
  replies = {}; pending = {}; deferred = new Set(); positions = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    const u = String(url);
    const m = u.match(/\/accounts\/([^/]+)\/cash/);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const r = replies[id];
      if (!r) return Promise.resolve(new Response(JSON.stringify({ success: false, error: { message: `Cuenta '${id}' no encontrada` } }), { status: 404 }));
      if (deferred.has(id)) return new Promise<Response>((resolve) => { (pending[id] ??= []).push(resolve); });
      return Promise.resolve(cashResponse(id, r));
    }
    if (u.includes('/portfolio/positions/')) return Promise.resolve(new Response(JSON.stringify({ status: 'success', data: positions }), { status: 200 }));
    return Promise.resolve(new Response('{}', { status: 503 }));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

/** Resuelve la primera solicitud de saldo retenida de la cuenta `id`. */
const release = async (id: string) => { await act(async () => { pending[id]!.shift()!(cashResponse(id, replies[id]!)); await Promise.resolve(); }); };

const mount = (ids: string[] = []) => render(
  <AppProvider><StrategyRecommenderMode3 accountsOverride={ids.map((id) => ({ id, alias: id, broker: 'ALPACA_PAPER' }))} /></AppProvider>,
);
const setField = (label: RegExp | string, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
const evaluate = () => fireEvent.click(screen.getByText('Evaluar cartera'));
const evaluated = () => waitFor(() => expect(screen.getByTestId('recommendation')).toBeDefined());
const previewBtn = () => screen.queryByText('Ver parámetros (solo lectura)') as HTMLButtonElement | null;
const fillConnected = () => { setField(/Strike CSP/, '100'); setField(/Prima/, '1'); setField(/Vencimiento/, '2026-12-18'); };
const evalBtn = () => screen.getByText('Evaluar cartera').closest('button') as HTMLButtonElement;

describe('Modo 3 · vigencia del resultado (STALE-1, STALE-2, origen)', () => {
  it('STALE-1: al cambiar de cuenta se oculta la recomendación y la previsualización de la cuenta anterior', async () => {
    replies = { rich: { cents: 100_000_000, src: 'PLATFORM_LEDGER' }, poor: { cents: 100, src: 'PLATFORM_LEDGER' } };
    mount(['rich', 'poor']); fillConnected();
    setField('Cuenta', 'rich'); evaluate(); await evaluated();
    expect(previewBtn()!.disabled).toBe(false);
    setField('Cuenta', 'poor');
    expect(screen.queryByTestId('recommendation')).toBeNull();
    expect(previewBtn()).toBeNull();
    evaluate(); await evaluated();
    expect(screen.getByTestId('recommendation').textContent).toContain('faltarían $9999');
  });

  it('STALE-2: al cambiar de ticker se oculta el resultado calculado para el símbolo anterior', async () => {
    replies = { a1: { cents: 5_000_000, src: 'PLATFORM_LEDGER' } };
    positions = [{ symbol: 'AAPL', strategyType: 'COVERED_CALL', status: 'FILLED', contractsCount: 2, strikeCents: 1 }];
    mount(['a1']); fillConnected(); evaluate(); await evaluated();
    setField('Ticker', 'MSFT');
    expect(screen.queryByTestId('recommendation')).toBeNull();
    expect(previewBtn()).toBeNull();
  });

  it('el cambio de ticker también invalida la simulación educativa (la previsualización usa el símbolo)', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '100'); setField(/Costo promedio/, '90'); setField(/Strike CC/, '100'); setField(/Prima/, '1'); setField(/Vencimiento/, '2026-12-18');
    evaluate(); await evaluated();
    expect(previewBtn()!.disabled).toBe(false);
    setField('Ticker', 'MSFT');
    expect(screen.queryByTestId('recommendation')).toBeNull();
    expect(previewBtn()).toBeNull();
  });

  it('la previsualización abierta se cierra al invalidar y no reaparece sola al reevaluar', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '100'); setField(/Costo promedio/, '90'); setField(/Strike CC/, '100'); setField(/Prima/, '1'); setField(/Vencimiento/, '2026-12-18');
    evaluate(); await evaluated();
    fireEvent.click(screen.getByText('Ver parámetros (solo lectura)'));
    expect(screen.queryByTestId('preview-sufficiency')).not.toBeNull(); // modal abierto
    setField('Ticker', 'MSFT');
    expect(screen.queryByTestId('preview-sufficiency')).toBeNull();
    evaluate(); await evaluated();
    expect(previewBtn()!.disabled).toBe(false);
    expect(screen.queryByTestId('preview-sufficiency')).toBeNull(); // requiere un clic nuevo del usuario
  });

  it('el cambio de origen oculta el resultado anterior', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Efectivo libre/, '777'); evaluate(); await evaluated();
    fireEvent.click(screen.getByText('Cuenta conectada'));
    expect(screen.queryByTestId('recommendation')).toBeNull();
  });
});

describe('Modo 3 · vigencia de solicitud (STALE-5)', () => {
  it('la respuesta lenta de A, llegada después de la de B, no sobrescribe el resultado de B', async () => {
    replies = { A: { cents: 100_000_000, src: 'PLATFORM_LEDGER' }, B: { cents: 100, src: 'PLATFORM_LEDGER' } };
    deferred = new Set(['A', 'B']);
    mount(['A', 'B']); setField(/Strike CSP/, '100');
    setField('Cuenta', 'A'); evaluate();
    setField('Cuenta', 'B'); evaluate();
    await waitFor(() => expect(pending['B']?.length).toBe(1));
    await release('B'); await evaluated();
    expect(screen.getByTestId('recommendation').textContent).toContain('faltarían $9999');
    await release('A'); // llega tarde
    expect((screen.getByLabelText('Cuenta') as HTMLSelectElement).value).toBe('B');
    expect(screen.getByTestId('recommendation').textContent).toContain('faltarían $9999');
    expect(screen.getByTestId('recommendation').textContent).not.toContain('hasta 100 contrato');
    expect(evalBtn().disabled).toBe(false);
  });

  it('una evaluación en curso se descarta al cambiar la selección y se limpia el indicador de carga', async () => {
    replies = { A: { cents: 100_000_000, src: 'PLATFORM_LEDGER' }, B: { cents: 100, src: 'PLATFORM_LEDGER' } };
    deferred = new Set(['A']);
    mount(['A', 'B']); setField(/Strike CSP/, '100');
    setField('Cuenta', 'A'); evaluate();
    await waitFor(() => expect(evalBtn().disabled).toBe(true)); // cargando
    setField('Cuenta', 'B');
    expect(evalBtn().disabled).toBe(false); // indicador limpio
    await release('A');
    expect(screen.queryByTestId('recommendation')).toBeNull(); // la respuesta de A no se muestra para B
    expect(evalBtn().disabled).toBe(false);
  });

  it('solo la solicitud vigente apaga el indicador de carga: la respuesta tardía de A no lo apaga mientras B sigue pendiente', async () => {
    replies = { A: { cents: 100_000_000, src: 'PLATFORM_LEDGER' }, B: { cents: 100, src: 'PLATFORM_LEDGER' } };
    deferred = new Set(['A', 'B']);
    mount(['A', 'B']); setField(/Strike CSP/, '100');
    setField('Cuenta', 'A'); evaluate();
    setField('Cuenta', 'B'); evaluate();
    await waitFor(() => expect(pending['B']?.length).toBe(1));
    await release('A'); // la obsoleta termina primero
    expect(evalBtn().disabled).toBe(true); // B sigue cargando
    expect(screen.queryByTestId('recommendation')).toBeNull();
    await release('B'); await evaluated();
    expect(evalBtn().disabled).toBe(false);
  });

  it('cambiar el ticker con una evaluación en curso también la descarta', async () => {
    replies = { A: { cents: 5_000_000, src: 'PLATFORM_LEDGER' } };
    deferred = new Set(['A']);
    mount(['A']); setField(/Strike CSP/, '100'); evaluate();
    await waitFor(() => expect(evalBtn().disabled).toBe(true));
    setField('Ticker', 'MSFT');
    await release('A');
    expect(screen.queryByTestId('recommendation')).toBeNull();
    expect(evalBtn().disabled).toBe(false);
  });
});

describe('Modo 3 · costo promedio vacío en la simulación educativa (EDU-2)', () => {
  it('CSP se evalúa con el costo vacío y no aparece PORTFOLIO_UNAVAILABLE', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '0'); setField(/Strike CSP/, '100'); setField(/Efectivo libre/, '10000');
    evaluate(); await evaluated();
    const rec = screen.getByTestId('recommendation').textContent ?? '';
    expect(rec).not.toContain('PORTFOLIO_UNAVAILABLE');
    expect(rec).toContain('Cash-Secured Put viable: hasta 1 contrato');
  });

  it('CC con costo vacío queda UNAVAILABLE por costo desconocido (no se trata como 0)', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Acciones$/, '100'); setField(/Strike CC/, '1'); evaluate(); await evaluated();
    expect(screen.getByTestId('cc-card').textContent).toContain('UNAVAILABLE');
    expect(screen.getByTestId('cc-card').textContent).toContain('Costo promedio desconocido');
  });

  it('un valor inválido nombra el campo en el motivo mostrado', async () => {
    mount(); fireEvent.click(screen.getByText('Simulación educativa'));
    setField(/Efectivo libre/, '-5'); evaluate(); await evaluated();
    expect(screen.getByTestId('snapshot-reasons').textContent).toContain('Efectivo libre');
  });
});

describe('Modo 3 · rotulado de la procedencia del efectivo (CONN-1)', () => {
  const evaluateWith = async (src: string | undefined) => {
    replies = { a1: { cents: 5_000_000, ...(src ? { src } : {}) } };
    mount(['a1']); fillConnected(); evaluate(); await evaluated();
    return {
      badge: Array.from(document.querySelectorAll('[data-testid=recommendation] span')).map((e) => e.textContent ?? '').join(' | '),
      note: screen.getByTestId('connected-note').textContent ?? '',
      reasons: screen.getByTestId('snapshot-reasons').textContent ?? '',
    };
  };

  it('la nota previa a evaluar no afirma ni niega verificación', () => {
    mount(['a1']);
    const note = screen.getByTestId('connected-note').textContent ?? '';
    expect(note).not.toMatch(/no es un saldo verificado|verificado con el broker|consultado al broker/i);
  });

  it('BROKER: insignia, nota y motivo coinciden y se aclara que no autoriza órdenes', async () => {
    const { badge, note, reasons } = await evaluateWith('BROKER');
    expect(badge).toContain('Saldo consultado al broker (solo lectura)');
    expect(badge).not.toContain('Libro de efectivo de la plataforma');
    expect(note).toContain('consultado al broker');
    expect(note).not.toContain('no es un saldo verificado');
    expect(note).toMatch(/no autoriza/i);
    expect(note).toContain('C09b');
    expect(reasons).toContain('consultado al broker');
    expect(reasons).not.toContain('NO está verificado');
  });

  it.each([['PLATFORM_LEDGER'], ['DEFAULT'], [undefined]])('procedencia %s: nunca se rotula como saldo del broker', async (src) => {
    const { badge, note, reasons } = await evaluateWith(src);
    expect(badge).toContain('Libro de efectivo de la plataforma');
    expect(badge).toContain('ESTIMACIÓN EDUCATIVA');
    expect(badge).not.toContain('consultado al broker');
    expect(note).toContain('no es un saldo verificado del broker');
    expect(note).not.toMatch(/no autoriza/i);
    expect(reasons).toContain('NO está verificado con el broker');
  });
});

describe('Modo 3 · corte posterior a la carga de feeds (D1-07-H, D1-07-I)', () => {
  const RECHAZO_TEMPORAL = 'captura del feed posterior al corte';

  /** Reloj monótono sintético: cada lectura avanza un segundo desde ASOF. El tiempo corre entre cargas. */
  const monotonicClock = () => {
    let tick = 0;
    return () => new Date(Date.parse(ASOF) + ++tick * 1000).toISOString();
  };

  const providerSpy = () => {
    const real = new LocalCoreEvaluationProvider();
    return { id: real.id, evaluate: vi.fn((request: CoreEvaluationRequest) => real.evaluate(request)) };
  };

  /** El servidor sella `observedAt` en el instante en que atiende la petición: usa el mismo reloj. */
  const feedsStampedOnRequest = (clock: () => string) =>
    vi.spyOn(defaultApiClient, 'getCoreFeeds').mockImplementation(async () => {
      const observedAt = clock();
      return {
        FUNDAMENTAL: { status: 'OK' as const, source: 'TEST_FIXTURE', observedAt, payload: {} },
        INSTITUCIONAL: { status: 'UNAVAILABLE' as const, reasonCode: 'NOT_REQUESTED', message: 'Fixture sintético' },
        NOTICIAS: { status: 'OK' as const, source: 'TEST_FIXTURE', observedAt, payload: {} },
        OPTION_VOLUME_HISTORY: null,
        parameters: { lookbackHours: 72, freshnessLimitSeconds: 86_400 },
      };
    });

  const runCores = async (asOf?: string) => {
    const clock = monotonicClock();
    feedsStampedOnRequest(clock);
    const provider = providerSpy();
    render(
      <AppProvider>
        <StrategyRecommenderMode3
          accountsOverride={[]}
          initialEnabled={['FUNDAMENTAL', 'NOTICIAS']}
          loadMarket={async (s: string) => bundleFixture(s)}
          provider={provider}
          now={clock}
          {...(asOf === undefined ? {} : { asOf })}
        />
      </AppProvider>,
    );
    fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'AAPL' } });
    fireEvent.click(screen.getByText(/Evaluar cores analíticos/));
    await waitFor(() => expect(provider.evaluate).toHaveBeenCalledTimes(1));
    const request = provider.evaluate.mock.calls[0]![0];
    const results = await provider.evaluate.mock.results[0]!.value;
    return { request, results };
  };

  const observedAtOf = (request: CoreEvaluationRequest, coreId: 'FUNDAMENTAL' | 'NOTICIAS') =>
    (request.feedDiagnostics?.[coreId] as { observedAt?: string } | undefined)?.observedAt;

  it('D1-07-H: el corte único queda en o después del observedAt de los feeds recibidos', async () => {
    const { request } = await runCores();
    for (const coreId of ['FUNDAMENTAL', 'NOTICIAS'] as const) {
      const observedAt = observedAtOf(request, coreId);
      expect(observedAt).toBeDefined();
      expect(Date.parse(observedAt!)).toBeLessThanOrEqual(Date.parse(request.asOf));
    }
  });

  it('D1-07-H: FUNDAMENTAL y NOTICIAS no se rechazan por captura posterior al corte', async () => {
    const { results } = await runCores();
    for (const coreId of ['FUNDAMENTAL', 'NOTICIAS'] as const) {
      const dto = results.find((r: { coreId: string }) => r.coreId === coreId);
      expect(dto).toBeDefined();
      expect(JSON.stringify(dto)).not.toContain(RECHAZO_TEMPORAL);
    }
  });

  it('D1-07-I: el asOf histórico explícito se conserva y un feed posterior sigue rechazándose (D1-07-E)', async () => {
    const { request, results } = await runCores(ASOF);
    expect(request.asOf).toBe(ASOF);
    const observedAt = observedAtOf(request, 'FUNDAMENTAL');
    expect(Date.parse(observedAt!)).toBeGreaterThan(Date.parse(ASOF));
    const dto = results.find((r: { coreId: string }) => r.coreId === 'FUNDAMENTAL');
    expect(JSON.stringify(dto)).toContain(RECHAZO_TEMPORAL);
  });
});
