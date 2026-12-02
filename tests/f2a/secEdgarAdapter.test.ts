// SIXSEVEN_RESCUE_SEC_FIXTURES_V1 — synthetic facts with explicit dates, units, inventory and debt.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  SecEdgarAdapter,
  SecTokenBucketRateLimiter,
} from '../../projects/rest-api/options_api/src/services/f2a/secEdgarAdapter.js';

describe('SecEdgarAdapter — Adaptador SEC EDGAR y Métricas Fundamentales', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('2.1 Token Bucket Rate Limiter (<= 10 req/s y control de ráfagas)', () => {
    it('Permite hasta 10 tokens en ráfaga inicial', () => {
      let currentTime = 1000;
      const limiter = new SecTokenBucketRateLimiter(10, 10, () => currentTime);

      expect(limiter.getTokenCount()).toBe(10);
      for (let i = 0; i < 10; i++) {
        expect(limiter.tryAcquire()).toBe(true);
      }
      // El 11vo token en el mismo instante es rechazado
      expect(limiter.tryAcquire()).toBe(false);
      expect(limiter.getTokenCount()).toBe(0);
    });

    it('Recarga tokens a una tasa constante de 10 por segundo (1 cada 100ms)', () => {
      let currentTime = 1000;
      const limiter = new SecTokenBucketRateLimiter(10, 10, () => currentTime);

      for (let i = 0; i < 10; i++) limiter.tryAcquire();
      expect(limiter.tryAcquire()).toBe(false);

      // Avanzar 200 ms -> debe recargar 2 tokens
      currentTime += 200;
      expect(limiter.tryAcquire()).toBe(true);
      expect(limiter.tryAcquire()).toBe(true);
      expect(limiter.tryAcquire()).toBe(false);
    });
  });

  describe('2.3 Guarda estricta de contacto (W-94-SEC-CONTACTO y WARNING 1)', () => {
    it('Rechaza contactos pendientes o ficticios en formato sintáctico', () => {
      const adapter = new SecEdgarAdapter();
      expect(adapter.hasValidContactFormat('<contacto-autorizado-pendiente>')).toBe(false);
      expect(adapter.hasValidContactFormat('contact@sixseven.io')).toBe(false);
      expect(adapter.hasValidContactFormat('dummy@test.com')).toBe(false);
      expect(adapter.hasValidContactFormat('')).toBe(false);
      expect(adapter.hasValidContactFormat(undefined)).toBe(false);
    });

    it('Distingue formato sintáctico válido de autorización del operador (WARNING 1)', () => {
      const adapter = new SecEdgarAdapter();
      expect(adapter.hasValidContactFormat('admin@sixseven-compliance.org')).toBe(true);
      expect(adapter.hasValidContactFormat('compliance@brokerage.com')).toBe(true);

      // La conformidad sintáctica NO acredita autorización por sí sola:
      expect(adapter.isContactAuthorized('compliance@brokerage.com')).toBe(false);
      expect(adapter.isContactAuthorized('compliance@brokerage.com', false)).toBe(false);
      // Solo con designación y aprobación explícita del operador es autorizado:
      expect(adapter.isContactAuthorized('compliance@brokerage.com', true)).toBe(true);
    });

    it('buildUserAgent rechaza UA arbitrario sin contacto o sin operador y fuerza inclusion del contacto (C-94-SEC-CONTACT)', () => {
      const adapterNoContact = new SecEdgarAdapter({ userAgent: 'CustomArbitraryAgent/1.0' });
      // Sin contacto autorizado, retorna vacío y no emite UA arbitrario
      expect(adapterNoContact.buildUserAgent()).toBe('');

      // Con contacto de formato válido pero sin aprobación del operador: cerrado por defecto
      const adapterUnapproved = new SecEdgarAdapter({
        contact: 'compliance@brokerage.com',
        operatorAuthorized: false,
        userAgent: 'CustomArbitraryAgent/1.0',
      });
      expect(adapterUnapproved.buildUserAgent()).toBe('');

      const adapterValid = new SecEdgarAdapter({
        contact: 'compliance@brokerage.com',
        operatorAuthorized: true,
        userAgent: 'CustomArbitraryAgent/1.0',
      });
      // Con contacto válido y aprobado, fuerza que el User-Agent incluya la identidad autorizada
      const ua = adapterValid.buildUserAgent();
      expect(ua).toContain('CustomArbitraryAgent/1.0');
      expect(ua).toContain('compliance@brokerage.com');
    });

    it('Múltiples instancias comparten el SEC_SHARED_RATE_LIMITER por proceso (W-94-SEC-QUOTA)', () => {
      const adapter1 = new SecEdgarAdapter();
      const adapter2 = new SecEdgarAdapter();
      // Ambos adaptadores usan por defecto la misma instancia compartida de rate limiter
      expect((adapter1 as any).rateLimiter).toBe((adapter2 as any).rateLimiter);
    });

    it('Sin contacto autorizado o sin operador: bloquea emisión y retorna NOT_CONFIGURED sin tocar red', async () => {
      const fetcher = vi.fn();
      const adapter = new SecEdgarAdapter({
        contact: 'compliance@some-plausible-domain.net',
        operatorAuthorized: false,
        fetcher,
      });

      const res = await adapter.getFundamentalMetrics('AAPL');
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('NOT_CONFIGURED');
      expect(res.message).toContain('CONTACT_REQUIRED_FOR_SEC_EDGAR');
      expect(fetcher).not.toHaveBeenCalled();
    });
  });

  describe('2.1 CIK Cache (24 horas)', () => {
    it('Almacena y reutiliza CIK en memoria sin repetir llamadas dentro de 24h', async () => {
      let now = 1000000;
      const fetcher = vi.fn(async () => ({
        ok: true,
        json: async () => ({
          '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' },
          '1': { cik_str: 789019, ticker: 'MSFT', title: 'Microsoft Corp' },
        }),
      } as any));

      const adapter = new SecEdgarAdapter({
        contact: 'authorized@test.com',
        operatorAuthorized: true,
        fetcher,
        clock: () => new Date(now),
      });

      const cik1 = await adapter.resolveCik('AAPL');
      expect(cik1).toBe('0000320193');
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Segunda consulta dentro de 24h: usa caché
      now += 12 * 3600 * 1000; // 12h después
      const cik2 = await adapter.resolveCik('MSFT');
      expect(cik2).toBe('0000789019');
      expect(fetcher).toHaveBeenCalledTimes(1); // No volvió a llamar fetch
    });
  });

  describe('2.2 Normalización de Company Facts XBRL a métricas fundamentales', () => {
    it('Normaliza correctamente Company Facts completos a contrato FundamentalMetrics', async () => {
      const fakeSubmissions = {
        filings: {
          recent: {
            form: ['10-Q', '4', '8-K'],
            filingDate: ['2026-10-30', '2026-10-20', '2026-10-15'],
            reportDate: ['2026-09-30', '2026-10-20', '2026-10-15'], accessionNumber: ['0000320193-26-000001'], acceptanceDateTime: ['2026-10-30T21:00:00.000Z'],
          },
        },
      };

      const fakeCompanyFacts = {
        facts: {
          'us-gaap': {
            EarningsPerShareDiluted: {
              units: {
                'USD/shares': [
                  { start: '2026-07-01', end: '2026-09-30', val: 1.64, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q', fy: 2026, fp: 'Q4' },
                ],
              },
            },
            Revenues: {
              units: {
                USD: [
                  { start: '2026-07-01', end: '2026-09-30', val: 94930000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                  { start: '2025-07-01', end: '2025-09-30', val: 89498000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
            OperatingIncomeLoss: {
              units: {
                USD: [
                  { start: '2026-07-01', end: '2026-09-30', val: 29591000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
            AssetsCurrent: {
              units: {
                USD: [
                  { end: '2026-09-30', val: 153200000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
            LiabilitiesCurrent: {
              units: {
                USD: [
                  { end: '2026-09-30', val: 125800000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
            InventoryNet: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
            DebtCurrent: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
            StockholdersEquity: {
              units: {
                USD: [
                  { end: '2026-09-30', val: 66980000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
            LongTermDebtNoncurrent: {
              units: {
                USD: [
                  { end: '2026-09-30', val: 95000000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' },
                ],
              },
            },
          },
        },
      };

      const fetcher = vi.fn(async (url: string) => {
        if (url.includes('submissions')) {
          return { ok: true, status: 200, json: async () => fakeSubmissions } as any;
        }
        if (url.includes('companyfacts')) {
          return { ok: true, status: 200, json: async () => fakeCompanyFacts } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const adapter = new SecEdgarAdapter({
        contact: 'compliance@market-test.com',
        operatorAuthorized: true,
        fetcher,
        clock: () => new Date('2026-11-17T12:00:00Z'),
      });
      adapter.setCikForTesting('AAPL', '0000320193');

      const res = await adapter.getFundamentalMetrics('AAPL');
      expect(res.ok).toBe(true);
      expect(res.data).toBeDefined();

      const d = res.data!;
      expect(d.source).toBe('SEC_EDGAR');
      expect(d.publishedAt).toBe('2026-10-30T21:00:00.000Z');
      expect(d.periodEnd).toBe('2026-09-30');

      // Métricas normalizadas
      expect(d.metrics.eps).toBe(1.64);
      expect(d.metrics.operatingMargin).toBeCloseTo(29591 / 94930, 4);
      expect(d.metrics.currentRatio).toBeCloseTo(153200 / 125800, 4);
      expect(d.metrics.debtToEquity).toBeCloseTo(95000 / 66980, 4);
      expect(d.metrics.revenueGrowthYoY).toBeCloseTo((94930 - 89498) / 89498, 4);
    });

    it('Emite DATA_INCOMPLETE estructurado si faltan métricas esenciales', async () => {
      const incompleteFacts = {
        facts: {
          'us-gaap': {
            EarningsPerShareDiluted: { units: { 'USD/shares': [{ start: '2026-07-01', end: '2026-09-30', val: 1.0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
            // Faltan Revenues, Current Assets, etc.
          },
        },
      };

      const fetcher = vi.fn(async (url: string) => {
        if (url.includes('submissions')) {
          return { ok: true, status: 200, json: async () => ({ filings: { recent: { form: ['10-Q'], filingDate: ['2026-10-30'], reportDate: ['2026-09-30'], accessionNumber: ['0000320193-26-000001'], acceptanceDateTime: ['2026-10-30T21:00:00.000Z'], } } }) } as any;
        }
        return { ok: true, status: 200, json: async () => incompleteFacts } as any;
      });

      const adapter = new SecEdgarAdapter({
        contact: 'compliance@market-test.com',
        operatorAuthorized: true,
        fetcher,
      });
      adapter.setCikForTesting('AAPL', '0000320193');

      const res = await adapter.getFundamentalMetrics('AAPL');
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('DATA_INCOMPLETE');
      expect(res.message).toContain('DATA_INCOMPLETE');
    });

    it('Maneja 429 RATE_LIMITED de SEC EDGAR', async () => {
      const fetcher = vi.fn(async () => ({ ok: false, status: 429 } as any));
      const adapter = new SecEdgarAdapter({
        contact: 'compliance@market-test.com',
        operatorAuthorized: true,
        fetcher,
      });
      adapter.setCikForTesting('AAPL', '0000320193');

      const res = await adapter.getFundamentalMetrics('AAPL');
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('RATE_LIMITED');
    });

    it('SUGGESTION: Adaptador inyectado sin config.operatorAuthorized propaga el argumento operatorAuthorized a resolveCik y getFundamentalMetrics', async () => {
      const fetcher = vi.fn(async (url: string) => {
        if (url.includes('company_tickers.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ '0': { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } }),
          } as any;
        }
        if (url.includes('submissions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              filings: { recent: { form: ['10-Q'], filingDate: ['2026-10-30'], reportDate: ['2026-09-30'], accessionNumber: ['0000320193-26-000001'], acceptanceDateTime: ['2026-10-30T21:00:00.000Z'], } },
            }),
          } as any;
        }
        if (url.includes('companyfacts')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              facts: {
                'us-gaap': {
                  EarningsPerShareDiluted: { units: { 'USD/shares': [{ start: '2026-07-01', end: '2026-09-30', val: 1.64, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  Revenues: { units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 94930000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }, { start: '2025-07-01', end: '2025-09-30', val: 89498000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  OperatingIncomeLoss: { units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 29591000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  AssetsCurrent: { units: { USD: [{ end: '2026-09-30', val: 153200000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  LiabilitiesCurrent: { units: { USD: [{ end: '2026-09-30', val: 125800000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  InventoryNet: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  DebtCurrent: { units: { USD: [{ end: '2026-09-30', val: 0, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  StockholdersEquity: { units: { USD: [{ end: '2026-09-30', val: 66980000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                  LongTermDebtNoncurrent: { units: { USD: [{ end: '2026-09-30', val: 95000000000, accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' }] } },
                },
              },
            }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      // Instancia inyectada SIN operatorAuthorized en config:
      const adapter = new SecEdgarAdapter({ fetcher });

      // Invocación pasando contact y operatorAuthorized por llamada:
      const res = await adapter.getFundamentalMetrics('AAPL', 'compliance@authorized-inst.org', true);
      expect(res.ok).toBe(true);
      expect(res.data?.source).toBe('SEC_EDGAR');
      expect(res.data?.metrics.eps).toBe(1.64);

      // Verificamos que resolveCik usó el User-Agent con el contacto autorizado gracias al 3er argumento:
      expect(fetcher).toHaveBeenCalledWith('https://www.sec.gov/files/company_tickers.json', expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': expect.stringContaining('compliance@authorized-inst.org'),
        }),
      }));
    });
  });
});
