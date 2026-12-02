import { describe, expect, it } from 'vitest';
import { baseRequest } from './helpers';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { supplementaryFromFeeds } from '../screener/feedAdapter';
import type { CoreFeedsResponse } from '../../services/api';

// Feeds sintéticos (cadena con OI/volumen, fechas de la fuente y línea base por contrato). Nada es dato real ni verificado.
const ASOF = '2026-11-09T22:00:00.000Z'; // lunes 17:00 ET: sesión cerrada
const strikes = [90, 100, 110].map((strike) => ({ strike, callOi: 100, putOi: 100 }));
const unavailable = { status: 'UNAVAILABLE', reasonCode: 'PROVIDER_NOT_CONFIGURED', message: 'x' } as const;
const feed = (): CoreFeedsResponse => ({
  FUNDAMENTAL: {
    status: 'OK', source: 'FINNHUB', observedAt: '2026-11-09T21:00:00.000Z',
    payload: { fundamentalInput: { observedAt: '2026-11-09T21:00:00.000Z', publishedAt: '2026-10-30T00:00:00.000Z', periodEnd: '2026-09-26', source: 'FINNHUB',
      metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1, peRatio: 18 } } },
  },
  NOTICIAS: unavailable,
  OPTION_VOLUME_HISTORY: null,
  parameters: { lookbackHours: 72, freshnessLimitSeconds: 86_400 },
  INSTITUCIONAL: {
    status: 'OK', source: 'ALPACA', observedAt: '2026-11-09T21:50:00.000Z',
    payload: { institutionalInput: {
      observedAt: '2026-11-09T21:50:00.000Z', source: 'ALPACA',
      // Cobertura declarada completa (INS-08): esta cadena sintética ES el vencimiento entero. Sin declararla, el
      // evaluador no lo infiere y las métricas no se calculan.
      market: { expirationDate: '2026-12-18', spotPrice: 100, selectedStrike: 100, putOpenInterest: 300, callOpenInterest: 300, putVolume: 90, callVolume: 100, currentTotalVolume: 190, openInterestDate: '2026-11-06', quoteAsOf: '2026-11-09T21:30:00.000Z', strikes,
        oiCoverage: { publishedContracts: 6, totalContracts: 6, usableStrikes: 3, totalStrikes: 3 }, volumeCoverage: { publishedContracts: 6, totalContracts: 6 } },
      contractVolume: { contractSymbol: 'AAPL261218P00100000', avgDailyVolume20D: 250, sessionCount: 20, currentVolume: 500, currentSessionDate: '2026-11-09' },
    } },
  },
});
const evaluate = async (only: 'FUNDAMENTAL' | 'INSTITUCIONAL', f: CoreFeedsResponse) =>
  (await new LocalCoreEvaluationProvider().evaluate({ ...baseRequest(), only: [only], strategy: 'CASH_SECURED_PUT', asOf: ASOF, evaluatedAt: ASOF, supplementary: supplementaryFromFeeds(f).supplementary }))[0]!;
const ev = (r: { evidence: { metric: string; observedValue: unknown }[] }, m: string) => r.evidence.find((e) => e.metric === m)?.observedValue;

describe('FUNDAMENTAL e INSTITUCIONAL conectados al feed general con la política académica', () => {
  it('el adaptador entrega ambas entradas y sus observaciones participan del corte asOf', () => {
    const { supplementary, observedAt } = supplementaryFromFeeds(feed());
    expect(supplementary.INSTITUCIONAL).toBeDefined();
    expect(supplementary.FUNDAMENTAL).toBeDefined();
    expect(observedAt).toContain('2026-11-09T21:50:00.000Z');
    expect(supplementaryFromFeeds({ ...feed(), INSTITUCIONAL: { ...unavailable, reasonCode: 'DATA_INCOMPLETE' } }).supplementary.INSTITUCIONAL).toBeUndefined();
  });

  it('INSTITUCIONAL: la política académica se aplica a los datos del feed (PASS) y queda registrada en la evidencia', async () => {
    const r = await evaluate('INSTITUCIONAL', feed());
    expect(r.status).toBe('PASS');
    expect(ev(r, 'INS-04.scope')).toBe('PER_CONTRACT');
    expect(ev(r, 'INS-04.alert')).toBe('UNUSUAL_VOLUME');
    expect(ev(r, 'INS-04.sessionStatus')).toBe('FINAL');
    expect(String(ev(r, 'INS-01.policyId'))).toContain('ACADEMIC-EXPERIMENTAL');
    expect(String(ev(r, 'INS-01.approvalRef'))).toContain('pendiente');
  });

  it('FUNDAMENTAL: PASS con publicación fechada; sin publishedAt → UNAVAILABLE (la obtención reciente no basta)', async () => {
    expect((await evaluate('FUNDAMENTAL', feed())).status).toBe('PASS');
    const undated = feed();
    if (undated.FUNDAMENTAL.status === 'OK') delete (undated.FUNDAMENTAL.payload.fundamentalInput as Record<string, unknown>).publishedAt;
    const r = await evaluate('FUNDAMENTAL', undated);
    expect(r.status).toBe('UNAVAILABLE');
    expect(ev(r, 'FND-01.issue.publishedAt')).toBe('MISSING_DATA');
  });

  it('sin feed (sin datos reales) ambos cores siguen UNAVAILABLE: la política no inventa datos', async () => {
    const none = { ...feed(), FUNDAMENTAL: unavailable, INSTITUCIONAL: unavailable } as CoreFeedsResponse;
    expect((await evaluate('FUNDAMENTAL', none)).status).toBe('UNAVAILABLE');
    expect((await evaluate('INSTITUCIONAL', none)).status).toBe('UNAVAILABLE');
  });
});
