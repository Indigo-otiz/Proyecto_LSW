/** Datos de prueba explícitos; sin credenciales ni llamadas reales. */
export const AS_OF = '2026-11-02T20:00:00.000Z';
export const EVALUATED_AT = '2026-11-02T20:05:00.000Z';
export const OBSERVED_AT = '2026-11-02T20:01:00.000Z';

export function hoursBefore(iso: string, hours: number): string {
  return new Date(Date.parse(iso) - hours * 3_600_000).toISOString();
}

let counter = 0;

export interface ArticleOverrides {
  id?: string;
  source?: string;
  url?: string;
  headline?: string;
  summary?: string;
  symbols?: string[];
  publishedAt?: string;
  ageHours?: number;
}

export function article(overrides: ArticleOverrides = {}): Record<string, unknown> {
  counter += 1;
  const { ageHours, ...rest } = overrides;
  return {
    id: `a-${counter}`,
    source: 'ALPACA',
    headline: `Neutral corporate update number ${counter}`,
    symbols: ['AAPL'],
    publishedAt: hoursBefore(AS_OF, ageHours ?? 1),
    ...rest,
  };
}

export function baseContext(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    symbol: 'aapl',
    strategy: 'CASH_SECURED_PUT',
    timeframe: '1Day',
    asOf: AS_OF,
    evaluatedAt: EVALUATED_AT,
    expirationDate: '2026-12-18',
    lookbackHours: 72,
    freshnessLimitSeconds: 3600,
    sources: [
      { source: 'ALPACA', status: 'OK', observedAt: OBSERVED_AT },
      { source: 'FINNHUB', status: 'OK', observedAt: OBSERVED_AT },
    ],
    earnings: { status: 'SCHEDULED', dates: [{ date: '2027-01-28', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT },
    articles: [],
    ...overrides,
  };
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const TOLERANCE = (expected: number): number => 1e-10 + 1e-9 * Math.abs(expected);
