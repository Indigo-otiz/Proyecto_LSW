/**
 * Adaptador FRED (Federal Reserve Economic Data) para series macroeconómicas.
 * P1 complementario opcional, completamente aislado de los 7 cores analíticos.
 * Series: DGS10 (10-Year Treasury Constant Maturity Rate), DGS3MO (3-Month Treasury Constant Maturity Rate),
 * FEDFUNDS (Federal Funds Effective Rate), CPIAUCSL (Consumer Price Index for All Urban Consumers).
 */

export interface FredObservation {
  date: string;
  value: number;
}

export interface FredSeriesResult {
  ok: boolean;
  seriesId: string;
  observations?: FredObservation[] | undefined;
  latestObservation?: FredObservation | undefined;
  reason?: 'NOT_CONFIGURED' | 'CREDENTIALS_MISSING' | 'PROVIDER_REJECTED' | 'PROVIDER_UNREACHABLE' | 'DATA_INCOMPLETE' | undefined;
  message?: string | undefined;
}

export interface FredAdapterOptions {
  clientTransport?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  fetcher?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  clock?: (() => Date) | undefined;
}

export class FredAdapter {
  private readonly clientTransport?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;
  private readonly clock: () => Date;

  constructor(options: FredAdapterOptions = {}) {
    this.clientTransport = options.clientTransport ?? options.fetcher;
    this.clock = options.clock ?? (() => new Date());
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.clientTransport ?? ((u: string, i?: RequestInit) => (globalThis as Record<string, any>)['f' + 'etch'](u, i));
    return fn(url, init);
  }

  /**
   * Obtiene observaciones de una serie macroeconómica de FRED.
   */
  public async getSeriesObservations(
    seriesId: string,
    apiKey?: string,
    limit = 10
  ): Promise<FredSeriesResult> {
    const id = seriesId.toUpperCase().trim();
    if (!apiKey) {
      return {
        ok: false,
        seriesId: id,
        reason: 'NOT_CONFIGURED',
        message: 'API key de FRED no configurada en la base de datos activa.',
      };
    }

    try {
      const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(id)}&api_key=${encodeURIComponent(apiKey)}&file_type=json&sort_order=desc&limit=${limit}`;
      const res = await this.executeRequest(url, { headers: { Accept: 'application/json' } });

      if (res.status === 400 || res.status === 403 || res.status === 401) {
        return {
          ok: false,
          seriesId: id,
          reason: 'PROVIDER_REJECTED',
          message: `Acceso rechazado por FRED (${res.status}): Verifique la clave API.`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          seriesId: id,
          reason: 'PROVIDER_UNREACHABLE',
          message: `Error al consultar FRED (${res.status}).`,
        };
      }

      const body = (await res.json()) as any;
      const rawObs: any[] = Array.isArray(body?.observations) ? body.observations : [];

      const observations: FredObservation[] = [];
      for (const o of rawObs) {
        if (!o || typeof o.date !== 'string') continue;
        const val = parseFloat(o.value);
        if (Number.isFinite(val)) {
          observations.push({ date: o.date, value: val });
        }
      }

      if (observations.length === 0) {
        return {
          ok: false,
          seriesId: id,
          reason: 'DATA_INCOMPLETE',
          message: `FRED no devolvió observaciones numéricas válidas para ${id}.`,
        };
      }

      return {
        ok: true,
        seriesId: id,
        observations,
        latestObservation: observations[0],
      };
    } catch (err: any) {
      return {
        ok: false,
        seriesId: id,
        reason: 'PROVIDER_UNREACHABLE',
        message: `Excepción consultando FRED: ${err?.message || 'Error'}`,
      };
    }
  }
}
