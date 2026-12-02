import { describe, expect, it, vi, beforeEach } from 'vitest';
import { FredAdapter } from '../../projects/rest-api/options_api/src/services/f2a/fredAdapter.js';

describe('FredAdapter — Adaptador macroeconómico FRED (Opcional P1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('Retorna NOT_CONFIGURED si falta la API key sin bloquear otros servicios', async () => {
    const adapter = new FredAdapter();
    const res = await adapter.getSeriesObservations('DGS10', '');

    expect(res.ok).toBe(false);
    expect(res.reason).toBe('NOT_CONFIGURED');
    expect(res.message).toContain('no configurada');
  });

  it('Normaliza observaciones macroeconómicas correctamente', async () => {
    const fakeObservations = {
      observations: [
        { date: '2026-11-15', value: '4.45' },
        { date: '2026-11-14', value: '4.42' },
        { date: '2026-11-13', value: '.' }, // Días no hábiles / feriados en FRED
      ],
    };

    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => fakeObservations,
    } as any));

    const adapter = new FredAdapter({ fetcher });
    const res = await adapter.getSeriesObservations('DGS10', 'FRED_TEST_KEY');

    expect(res.ok).toBe(true);
    expect(res.observations).toHaveLength(2);
    expect(res.latestObservation).toEqual({ date: '2026-11-15', value: 4.45 });
  });

  it('Maneja 401/403 con PROVIDER_REJECTED', async () => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 400 } as any));
    const adapter = new FredAdapter({ fetcher });
    const res = await adapter.getSeriesObservations('FEDFUNDS', 'INVALID_KEY');

    expect(res.ok).toBe(false);
    expect(res.reason).toBe('PROVIDER_REJECTED');
  });
});
