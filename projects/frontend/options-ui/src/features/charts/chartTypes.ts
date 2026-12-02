import type { Candle, CoreId, CoreStrategy } from '@sixseven/contracts';
export type { Candle };

export type ChartTimeframe = '1Week' | '1Day' | '1Hour' | '15Min';

/** Las cinco categorías de marcadores del Plan Maestro. */
export type MarkerCategory =
  | 'SIGNAL_GENERATED'
  | 'POSITION_OPENED'
  | 'POSITION_CLOSED'
  | 'POSITION_EXPIRED'
  | 'POSITION_ASSIGNED';

export const MARKER_CATEGORIES: readonly MarkerCategory[] = [
  'SIGNAL_GENERATED',
  'POSITION_OPENED',
  'POSITION_CLOSED',
  'POSITION_EXPIRED',
  'POSITION_ASSIGNED',
];

export interface AnalyticMarkerEvent {
  category: MarkerCategory;
  /** Fecha de evaluación del contexto (ISO-8601). El marcador se ancla a su sesión, no a "la vela actual". */
  asOf: string;
  direction?: 'UP' | 'DOWN';
  strategy?: CoreStrategy;
  coreId?: CoreId;
  label?: string;
}

export interface MarkerBuildResult<T> {
  markers: T[];
  /** Eventos anteriores a la primera vela del historial. */
  clippedBeforeRange: number;
  /** Eventos que no tienen sesión de velas posible (p. ej. sin velas). */
  unplotted: number;
}

export interface CatalystBanner {
  kind: 'EARNINGS';
  date: string;
  daysRemaining: number;
  text: string;
}

export interface ChartCandle {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type ReadonlyCandles = readonly Candle[];
