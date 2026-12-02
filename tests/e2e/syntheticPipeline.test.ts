import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { CoreFeedService, type FeedCapability, type FeedProviderPort } from '../../projects/rest-api/options_api/src/services/f2a/coreFeeds.js';
import { CoreFeedController } from '../../projects/rest-api/options_api/src/controllers/f2a/coreFeedController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import { ApiClient } from '../../projects/frontend/options-ui/src/services/api';
import { LocalCoreEvaluationProvider } from '../../projects/frontend/options-ui/src/features/confluence/coreProvider';
import { supplementaryFromFeeds } from '../../projects/frontend/options-ui/src/features/screener/feedAdapter';
import { pickCandidate, runStagedScan } from '../../projects/frontend/options-ui/src/features/screener/scanEngine';
import { DEFAULT_SELECTION, rankOpportunities } from '../../projects/frontend/options-ui/src/features/screener/ranking';
import { DEFAULT_FILTERS, type Opportunity } from '../../projects/frontend/options-ui/src/features/screener/screenerTypes';
import { bundleFixture } from '../../projects/frontend/options-ui/src/features/__tests__/helpers';

/**
 * RECORRIDO INTEGRADO CON DOBLES — NO es una conexión con proveedores reales.
 * Proveedor simulado (fetch de prueba con la forma documentada) → CoreFeedService → endpoint HTTP real (Express, puerto efímero)
 * → ApiClient del frontend (fetch real) → adaptador → evaluadores reales de los cores con la política académica C05 → escaneo y ranking.
 * Datos 100 % sintéticos, credenciales «SYNTH_*», sin brokers, sin órdenes, sin escrituras remotas.
 */
const NOW = new Date('2026-11-10T21:30:00Z'); // martes 16:30 ET: sesión cerrada (INS-04 definitivo)
const TODAY = '2026-11-10';
const EXP = '2026-12-18';
const SYMBOLS = { GOOD: 'AAA', FUND_FAIL: 'BBB', INCOMPLETE: 'CCC' } as const;
const GOOD_METRICS = { epsTTM: 5, revenueGrowthTTMYoy: 8, 'totalDebt/totalEquityQuarterly': 1.2, operatingMarginTTM: 20, currentRatioQuarterly: 1.6, quickRatioQuarterly: 1.2, peTTM: 20 };
const METRICS: Record<string, Record<string, number>> = {
  AAA: GOOD_METRICS,
  BBB: { ...GOOD_METRICS, 'totalDebt/totalEquityQuarterly': 2.6 }, // supera 2.0 y 3.0 → FAIL
  CCC: GOOD_METRICS,
};

const occ = (root: string, side: 'C' | 'P', strike: number) => `${root}261218${side}${String(Math.round(strike * 1000)).padStart(8, '0')}`;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
// 20 sesiones bursátiles previas a TODAY: días hábiles (lun–vie) en orden ascendente. Sin calendario de feriados: en este rango
// (2026-10-13 a 2026-11-09) no hay festivos de NYSE. Es un fixture de prueba, no un calendario bursátil.
const PRIOR_SESSIONS: string[] = (() => {
  const out: string[] = [];
  for (let t = Date.parse(`${TODAY}T00:00:00Z`) - 86_400_000; out.length < 20; t -= 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift(d.toISOString().slice(0, 10));
  }
  return out;
})();
const seen: string[] = [];

// Estrategia de la UI: el strike de cada oportunidad es el que elegiría el escaneo sobre el paquete de mercado sintético.
const bundle = (symbol: string) => {
  const b = bundleFixture(symbol, { fetchedAt: '2026-11-10T21:00:00.000Z' });
  return { ...b, chain: b.chain.map((r) => ({ ...r, symbol: occ(symbol, r.optionType === 'PUT' ? 'P' : 'C', r.strike) })) }; // contratos OCC del subyacente
};
const pickedStrike = pickCandidate(bundle('AAA').chain, 'CASH_SECURED_PUT', bundle('AAA').spot!.price, bundle('AAA').fetchedAt)!.row.strike;

function fakeProviders() {
  return (async (url: string) => {
    const u = decodeURIComponent(url);
    seen.push(u);
    const sym = u.match(/(?:symbol|underlying_symbols)=([A-Z]+)/)?.[1] ?? u.match(/snapshots\/([A-Z]+)/)?.[1] ?? '';
    if (u.includes('finnhub.io/api/v1/stock/metric')) return json({ metric: METRICS[sym] ?? {}, series: { quarterly: { currentRatio: [{ period: '2026-09-30' }] } } });
    if (u.includes('finnhub.io/api/v1/stock/filings')) return json(sym === 'CCC' ? [] : [{ form: '10-Q', filedDate: '2026-10-30 00:00:00' }]); // CCC: sin fecha de publicación
    if (u.includes('options/contracts')) {
      const strikes = [pickedStrike - 10, pickedStrike, pickedStrike + 10];
      const list = strikes.flatMap((k) => [
        { symbol: occ(sym, 'C', k), expiration_date: EXP, strike_price: String(k), type: 'call', open_interest: '800', open_interest_date: TODAY },
        { symbol: occ(sym, 'P', k), expiration_date: EXP, strike_price: String(k), type: 'put', open_interest: '700', open_interest_date: TODAY },
      ]);
      return json({ option_contracts: list, next_page_token: null });
    }
    if (u.includes('v1beta1/options/bars')) {
      const symbols = (u.match(/symbols=([^&]*)/)?.[1] ?? '').split(',');
      const one = symbols.length === 1; // historial de un contrato (20 sesiones previas + hoy) vs barras de la cadena (solo hoy)
      return json({ bars: Object.fromEntries(symbols.map((s) => [s, one
        ? [...PRIOR_SESSIONS.map((d) => ({ t: `${d}T04:00:00Z`, v: 100 })), { t: `${TODAY}T05:00:00Z`, v: 100 }]
        : [{ t: `${TODAY}T05:00:00Z`, v: 100 }]])), next_page_token: null });
    }
    if (u.includes('options/snapshots')) {
      return json({ snapshots: { [occ(sym, 'P', pickedStrike)]: { latestQuote: { t: '2026-11-10T21:10:00Z' } } }, next_page_token: null });
    }
    if (u.includes('v1beta1/news')) return json({ news: [] });
    if (u.includes('calendar/earnings')) return json({ earningsCalendar: [] });
    throw new Error(`sin doble para ${u}`);
  }) as never;
}

const catalog: FeedProviderPort = {
  async resolve(capability: FeedCapability) {
    const map: Partial<Record<FeedCapability, { code: string; apiKey: string; secretKey?: string }>> = {
      FUNDAMENTALS: { code: 'FINNHUB', apiKey: 'SYNTH_FIN' }, CORPORATE_ACTIONS: { code: 'FINNHUB', apiKey: 'SYNTH_FIN' },
      NEWS: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' }, OPTION_CHAIN: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' },
      OPTION_VOLUME_HISTORY: { code: 'ALPACA', apiKey: 'SYNTH_K', secretKey: 'SYNTH_S' },
    };
    const a = map[capability];
    return a ? { ok: true, providerCode: a.code, credentials: { apiKey: a.apiKey, secretKey: a.secretKey } } : { ok: false, reason: 'NOT_CONFIGURED' };
  },
};

let server: Server;
let base = '';
const stub = new Proxy({}, { get: () => () => undefined }) as never; // controladores ajenos al recorrido (nunca se invocan)

beforeAll(async () => {
  const service = new CoreFeedService({ providers: catalog, fetcher: fakeProviders(), now: () => NOW });
  const app = express();
  app.use(express.json());
  app.use('/api/v2', createV2Router({
    orderIntentController: stub, cashController: stub, coreFeedController: new CoreFeedController(service),
    transmissionGate: () => false, // igual que bootstrapV2: P-1 cerrada
  } as never));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // El cliente usa la ruta relativa «/api/v2» (como tras el proxy del despliegue): se dirige al servidor local con el fetch real.
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (u: string | URL, i?: RequestInit) => realFetch(typeof u === 'string' && u.startsWith('/') ? `${base}${u}` : u, i));
});
afterAll(async () => { vi.unstubAllGlobals(); await new Promise((r) => server.close(r)); });

const ev = (r: { evidence: { metric: string; observedValue: unknown }[] }, m: string) => r.evidence.find((e) => e.metric === m)?.observedValue;

describe('proveedor simulado → CoreFeedService → HTTP → ApiClient → adaptador → cores', () => {
  it('símbolo completo: el endpoint entrega ambos feeds y los cores reales con la política C05 dan PASS', async () => {
    const api = new ApiClient();
    expect(api.apiBase).toBe('/api/v2');
    const b = bundle('AAA');
    const feeds = await api.getCoreFeeds('AAA', EXP, b.spot!.price, occ('AAA', 'P', pickedStrike));
    expect(feeds?.FUNDAMENTAL.status).toBe('OK');
    expect(feeds?.INSTITUCIONAL.status).toBe('OK');
    const { supplementary, observedAt } = supplementaryFromFeeds(feeds);
    const asOf = observedAt.reduce((a, c) => (c > a ? c : a), b.fetchedAt);
    const out = await new LocalCoreEvaluationProvider().evaluate({
      symbol: 'AAA', strategy: 'CASH_SECURED_PUT', asOf, evaluatedAt: asOf, candles: b.candles, spot: b.spot, supplementary, only: ['FUNDAMENTAL', 'INSTITUCIONAL'],
    } as never);
    const byId = Object.fromEntries(out.map((r) => [r.coreId, r]));
    expect(byId.FUNDAMENTAL!.status).toBe('PASS');
    expect(byId.INSTITUCIONAL!.status).toBe('PASS');
    expect(String(ev(byId.FUNDAMENTAL!, 'FND-01.policyId') ?? ev(byId.FUNDAMENTAL!, 'FND-01.policy'))).toContain('ACADEMIC-EXPERIMENTAL');
    expect(ev(byId.INSTITUCIONAL!, 'INS-04.sessionStatus')).toBe('FINAL'); // 16:30 ET: sesión cerrada
  });

  it('FAIL (D/E 2.6 supera el techo de 2.0 en CSP) y UNAVAILABLE (sin fecha de publicación) con datos incompletos', async () => {
    const api = new ApiClient();
    const run = async (symbol: string) => {
      const b = bundle(symbol);
      const feeds = await api.getCoreFeeds(symbol, EXP, b.spot!.price, occ(symbol, 'P', pickedStrike));
      const { supplementary, observedAt } = supplementaryFromFeeds(feeds);
      const asOf = observedAt.reduce((a, c) => (c > a ? c : a), b.fetchedAt);
      const out = await new LocalCoreEvaluationProvider().evaluate({ symbol, strategy: 'CASH_SECURED_PUT', asOf, evaluatedAt: asOf, candles: b.candles, spot: b.spot, supplementary, only: ['FUNDAMENTAL'] } as never);
      return out[0]!;
    };
    expect((await run('BBB')).status).toBe('FAIL');
    const c = await run('CCC');
    expect(c.status).toBe('UNAVAILABLE');
    expect(ev(c, 'FND-01.issue.publishedAt')).toBe('MISSING_DATA');
  });

  it('feed ausente (símbolo sin contrato OCC): INSTITUCIONAL no se inventa', async () => {
    const feeds = await new ApiClient().getCoreFeeds('AAA', EXP, 100);
    expect(feeds?.INSTITUCIONAL).toMatchObject({ status: 'UNAVAILABLE', reasonCode: 'INVALID_REQUEST' });
    expect(supplementaryFromFeeds(feeds).supplementary.INSTITUCIONAL).toBeUndefined();
  });
});

describe('escaneo y ranking con los feeds simulados', () => {
  it('el ranking recalcula con las evaluaciones: PASS sube, FAIL/UNAVAILABLE se reflejan y Monte Carlo pendiente baja el nivel', async () => {
    const api = new ApiClient();
    const provider = new LocalCoreEvaluationProvider();
    const selFeeds = { enabled: ['FUNDAMENTAL', 'INSTITUCIONAL'] as never[], weights: {} };
    const filters = { ...DEFAULT_FILTERS, minConfluencePct: 0, minAnnualizedPct: 0 };
    const out = await runStagedScan(['AAA', 'BBB', 'CCC'], 'CASH_SECURED_PUT', filters, {
      loadMarket: async (s) => bundle(s), provider, selection: selFeeds, maxFinalists: 5, yieldToUi: async () => undefined,
      // D-T/R(a): asOf=max(reloj del fixture, fetchedAt); las fechas de feeds no adelantan el corte.
      now: () => NOW.toISOString(),
      loadSupplementary: async (symbol, contract, spot) => supplementaryFromFeeds(await api.getCoreFeeds(symbol, contract.expirationDate, spot, contract.symbol)),
    }, () => undefined);
    expect(out.opportunities.map((o) => o.symbol).sort()).toEqual(['AAA', 'BBB', 'CCC']);
    const status = (o: Opportunity, id: string) => o.results.find((r) => r.coreId === id)?.status;
    const [a, b, c] = ['AAA', 'BBB', 'CCC'].map((s) => out.opportunities.find((o) => o.symbol === s)!);
    expect([status(a!, 'FUNDAMENTAL'), status(a!, 'INSTITUCIONAL')]).toEqual(['PASS', 'PASS']);
    expect(status(b!, 'FUNDAMENTAL')).toBe('FAIL');
    expect(status(c!, 'FUNDAMENTAL')).toBe('UNAVAILABLE');
    const ranking = rankOpportunities(out.opportunities, selFeeds, 'confluence', filters);
    const order = ranking.ranked.map((r) => r.opportunity.symbol);
    expect(order[0]).toBe('AAA'); // la única con ambos cores a favor
    expect(order.indexOf('AAA')).toBeLessThan(order.indexOf('BBB'));
    if (process.env.SIXSEVEN_DEMO) {
      const rows = ranking.ranked.map((r, i) => ({
        '#': i + 1, símbolo: r.opportunity.symbol, contrato: r.opportunity.optionSymbol, confluencia: `${r.summary.confluencePct ?? '—'} %`,
        habilitados: selFeeds.enabled.length, evaluables: r.summary.evaluableCount, 'sin datos': selFeeds.enabled.length - r.summary.evaluableCount,
        FUNDAMENTAL: status(r.opportunity, 'FUNDAMENTAL'), INSTITUCIONAL: status(r.opportunity, 'INSTITUCIONAL'),
      }));
      console.log('== DEMOSTRACIÓN EXPERIMENTAL — datos SINTÉTICOS, proveedores SIMULADOS, política C05 académica (no es validación financiera ni autoriza operar) ==');
      console.table(rows);
      console.log('La confluencia es una puntuación sobre los cores EVALUABLES; no mide cobertura ni es una probabilidad de ganancia.');
      console.log('Sin evaluar (UNAVAILABLE en todos los cores activos):', ranking.notEvaluable.map((r) => r.opportunity.symbol).join(', ') || 'ninguno');
    }
    // Al activar Monte Carlo (no evaluado en esta etapa) las filas pasan a PRELIMINARY: el ranking lo declara, no lo oculta.
    const withMc = rankOpportunities(out.opportunities, { enabled: ['FUNDAMENTAL', 'INSTITUCIONAL', 'MONTE_CARLO'] as never[], weights: {} }, 'confluence', filters);
    expect(withMc.ranked.every((r) => r.stage === 'PRELIMINARY')).toBe(true);
    expect(withMc.pendingCores).toContain('MONTE_CARLO');
  });
});

describe('fixture de historial INS-04', () => {
  it('20 sesiones previas: cantidad exacta, orden ascendente, sin fines de semana y anteriores a la sesión evaluada', () => {
    expect(PRIOR_SESSIONS).toHaveLength(20);
    expect(new Set(PRIOR_SESSIONS).size).toBe(20);
    expect([...PRIOR_SESSIONS].sort()).toEqual(PRIOR_SESSIONS);
    expect(PRIOR_SESSIONS.every((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()))).toBe(true);
    expect(PRIOR_SESSIONS.every((d) => d < TODAY)).toBe(true);
    expect(PRIOR_SESSIONS[0]).toBe('2026-10-13');
    expect(PRIOR_SESSIONS.at(-1)).toBe('2026-11-09');
  });
});

describe('seguridad del recorrido', () => {
  it('rutas de transmisión bloqueadas por la compuerta P-1 y /execution/execute no existe en la composición predeterminada', async () => {
    for (const path of ['/orders/csp/preview', '/orders/cc/submit', '/orders/intents/abc/submit', '/orders/intents/abc/reconcile', '/brokers/alpaca/orders', '/trading/reconcile']) {
      const res = await fetch(`${base}/api/v2${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(res.status, path).toBe(403);
      expect((await res.json()).error.code).toBe('TRANSMISSION_DISABLED');
    }
    expect((await fetch(`${base}/api/v2/execution/execute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(404);
    const boot = readFileSync(new URL('../../projects/rest-api/options_api/src/bootstrapV2.ts', import.meta.url), 'utf8');
    expect(boot).toMatch(/transmissionGate:\s*\(\)\s*=>\s*false/);
    expect(boot).not.toMatch(/^\s*multibrokerExecutionController\b/m); // el controlador de /execution no se pasa al router
  });

  it('ninguna llamada simulada usó credenciales reales ni endpoints de órdenes', () => {
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((u) => /\/v2\/orders|\/trading\/|\/positions|\/account\b|order/i.test(u.replace(/orders?_?by|options\/contracts/g, '')))).toEqual([]);
  });
});
