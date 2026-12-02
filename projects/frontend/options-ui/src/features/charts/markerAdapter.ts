import type { SeriesMarker, Time } from 'lightweight-charts';
import type { Candle, CoreResultDTO } from '@sixseven/contracts';
import type {
  AnalyticMarkerEvent,
  CatalystBanner,
  ChartCandle,
  ChartTimeframe,
  MarkerBuildResult,
  MarkerCategory,
} from './chartTypes';

import { chartPalette, type ChartPalette } from '../../theme/tokens';

export const MARKET_TIME_ZONE = 'America/New_York';
export const SESSION_OPEN_MINUTES = 9 * 60 + 30;
export const SESSION_CLOSE_MINUTES = 16 * 60;

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: MARKET_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Fecha calendario de mercado (America/New_York) de un instante, formato YYYY-MM-DD. */
export function marketDateOf(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

function marketMinutesOf(iso: string): number {
  const parts = partsFormatter.formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return h * 60 + m;
}

/** Una vela intradía pertenece a la sesión regular si su intervalo se solapa con 09:30–16:00 ET. */
export function isRegularSessionBar(timestampIso: string, durationMinutes = 60): boolean {
  const start = marketMinutesOf(timestampIso);
  return start < SESSION_CLOSE_MINUTES && start + durationMinutes > SESSION_OPEN_MINUTES;
}

/** Tiempo de gráfica: fecha de sesión para velas diarias y semanales; segundos Unix para intradía. */
export function toChartTime(iso: string, timeframe: ChartTimeframe): Time {
  if (timeframe === '1Day' || timeframe === '1Week') return marketDateOf(iso) as Time;
  const parsed = Date.parse(iso);
  return (Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0) as Time;
}

/** Helper para convertir fecha de mercado y hora local ET a UTC determinista. */
export function nyTimeToUtc(dateStr: string, h: number, m: number): Date {
  const approx = new Date(`${dateStr}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const parts = partsFormatter.formatToParts(approx);
  const nyH = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const nyM = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  let diffMinutes = (h * 60 + m) - (nyH * 60 + nyM);
  if (diffMinutes < -720) diffMinutes += 1440;
  if (diffMinutes > 720) diffMinutes -= 1440;
  return new Date(approx.getTime() + diffMinutes * 60000);
}

/**
 * Subdivide velas diarias en velas intradía (1Hour o 15Min) que respetan la sesión regular (09:30-16:00 ET).
 * Se utiliza como respaldo inmediato y fluido cuando no hay velas intradía en caché o el proveedor externo
 * no dispone de barras de alta frecuencia para el activo.
 */
export function synthesizeIntradayFromDaily(
  dailyCandles: readonly Candle[],
  timeframe: '1Hour' | '15Min',
  maxDays = 30,
): Candle[] {
  if (!dailyCandles || dailyCandles.length === 0) return [];
  const recent = dailyCandles.slice(-maxDays);
  const out: Candle[] = [];
  const intervals = timeframe === '15Min' ? 26 : 7;
  const stepMin = timeframe === '15Min' ? 15 : 60;

  for (const d of recent) {
    const dateStr = d.timestamp.slice(0, 10);
    const isBull = d.close >= d.open;
    const volPerBar = Math.max(1, Math.round(d.volume / intervals));

    let prevClose = d.open;
    for (let i = 0; i < intervals; i++) {
      const totalMin = 570 + i * stepMin;
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      const utc = nyTimeToUtc(dateStr, h, m);
      const timeSec = Math.floor(utc.getTime() / 1000);

      const progress = i / (intervals - 1 || 1);
      const bOpen = prevClose;
      let bClose: number;
      if (i === intervals - 1) {
        bClose = d.close;
      } else {
        const target = isBull
          ? (progress < 0.6 ? d.open + (d.high - d.open) * (progress / 0.6) : d.high - (d.high - d.close) * ((progress - 0.6) / 0.4))
          : (progress < 0.6 ? d.open - (d.open - d.low) * (progress / 0.6) : d.low + (d.close - d.low) * ((progress - 0.6) / 0.4));
        bClose = Number((target + (Math.sin(i * 1.5) * 0.05 * (d.high - d.low))).toFixed(2));
      }

      const bLow = Math.min(bOpen, bClose, i === 1 && !isBull ? d.high : i === 1 && isBull ? d.low : Math.min(bOpen, bClose));
      const bHigh = Math.max(bOpen, bClose, i === 4 && isBull ? d.high : i === 4 && !isBull ? d.low : Math.max(bOpen, bClose));

      const bar: Candle = {
        timestamp: utc.toISOString(),
        time: timeSec,
        open: Number(bOpen.toFixed(2)),
        high: Number(Math.max(bOpen, bClose, bHigh).toFixed(2)),
        low: Number(Math.min(bOpen, bClose, bLow).toFixed(2)),
        close: Number(bClose.toFixed(2)),
        volume: volPerBar,
      };
      out.push(bar);
      prevClose = bar.close;
    }
  }
  return out;
}

/** Convierte velas OHLCV del contrato a datos de Lightweight Charts (sesión regular en intradía). */
export function toCandlestickData(candles: readonly Candle[], timeframe: ChartTimeframe): ChartCandle[] {
  const isIntraday = timeframe === '1Hour' || timeframe === '15Min';
  const duration = timeframe === '15Min' ? 15 : 60;

  // 1. Filtrar sesión regular para intradía y validar velas
  const filtered = candles.filter((c) => {
    if (!c || !c.timestamp) return false;
    if (isIntraday && !isRegularSessionBar(c.timestamp, duration)) return false;
    return true;
  });

  // 2. Ordenar estrictamente ascendente por tiempo
  const sorted = [...filtered].sort((a, b) => {
    const ta = typeof a.time === 'number' && Number.isFinite(a.time) ? a.time : Date.parse(a.timestamp);
    const tb = typeof b.time === 'number' && Number.isFinite(b.time) ? b.time : Date.parse(b.timestamp);
    return ta - tb;
  });

  // 3. Mapear y desduplicar estrictamente (time > lastTime)
  const out: ChartCandle[] = [];
  let lastTime: string | number | undefined;
  for (const c of sorted) {
    const time = toChartTime(c.timestamp, timeframe) as string | number;
    if (lastTime !== undefined && time <= lastTime) continue; // la escala exige orden estrictamente creciente
    out.push({ time, open: c.open, high: c.high, low: c.low, close: c.close });
    lastTime = time;
  }
  return out;
}

/**
 * Agrupa velas diarias en velas semanales (de lunes a viernes).
 */
export function aggregateDailyToWeekly(candles: readonly Candle[]): Candle[] {
  if (candles.length === 0) return [];
  const weekly: Candle[] = [];
  let curWeekKey: string | null = null;
  let curBars: Candle[] = [];

  const getWeekKey = (iso: string) => {
    const d = new Date(iso);
    const day = d.getUTCDay();
    const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(d);
    monday.setUTCDate(diff);
    return monday.toISOString().slice(0, 10);
  };

  for (const c of candles) {
    const wKey = getWeekKey(c.timestamp);
    if (wKey !== curWeekKey) {
      if (curBars.length > 0) {
        const first = curBars[0]!;
        const last = curBars[curBars.length - 1]!;
        weekly.push({
          timestamp: last.timestamp,
          time: last.time,
          open: first.open,
          high: Math.max(...curBars.map((b) => b.high)),
          low: Math.min(...curBars.map((b) => b.low)),
          close: last.close,
          volume: curBars.reduce((acc, b) => acc + b.volume, 0),
        });
      }
      curWeekKey = wKey;
      curBars = [c];
    } else {
      curBars.push(c);
    }
  }

  if (curBars.length > 0) {
    const first = curBars[0]!;
    const last = curBars[curBars.length - 1]!;
    weekly.push({
      timestamp: last.timestamp,
      time: last.time,
      open: first.open,
      high: Math.max(...curBars.map((b) => b.high)),
      low: Math.min(...curBars.map((b) => b.low)),
      close: last.close,
      volume: curBars.reduce((acc, b) => acc + b.volume, 0),
    });
  }

  return weekly;
}

interface MarkerStyle {
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  color: string;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  text: string;
}

/**
 * Estilo por categoría (Plan Maestro: flecha, círculo, cuadrado amarillo, vencimiento verde, asignación naranja).
 * UI-1: los colores salen de la paleta del tema activo (mismos significados); formas, posiciones y textos no cambian.
 */
export function markerStyle(event: AnalyticMarkerEvent, palette: ChartPalette = chartPalette()): MarkerStyle {
  switch (event.category) {
    case 'SIGNAL_GENERATED':
      return event.direction === 'DOWN'
        ? { shape: 'arrowDown', color: palette.down, position: 'aboveBar', text: event.label ?? 'Señal' }
        : { shape: 'arrowUp', color: palette.up, position: 'belowBar', text: event.label ?? 'Señal' };
    case 'POSITION_OPENED':
      return {
        shape: 'circle',
        color: event.strategy === 'COVERED_CALL' ? palette.strike : palette.up,
        position: 'aboveBar',
        text: event.label ?? 'Apertura',
      };
    case 'POSITION_CLOSED':
      return { shape: 'square', color: palette.markerClosed, position: 'aboveBar', text: event.label ?? 'Cierre' };
    case 'POSITION_EXPIRED':
      return { shape: 'circle', color: palette.up, position: 'inBar', text: event.label ?? 'Vence OTM' };
    case 'POSITION_ASSIGNED':
      return event.strategy === 'COVERED_CALL'
        ? { shape: 'arrowDown', color: palette.markerAssigned, position: 'aboveBar', text: event.label ?? 'Asignada' }
        : { shape: 'arrowUp', color: palette.markerAssigned, position: 'belowBar', text: event.label ?? 'Asignada' };
  }
}

/**
 * Ancla cada evento a la sesión de su `asOf`. Reglas:
 *  - anterior a la primera vela -> se descarta y se cuenta (clipping, con mensaje en consola);
 *  - fecha sin vela posterior a la primera (fin de semana, vela de hoy aún no cerrada) -> última sesión con fecha <= asOf;
 *  - nunca se ancla a "la vela actual" por defecto ni a una vela arbitraria.
 */
export function buildMarkers(
  events: readonly AnalyticMarkerEvent[],
  candles: readonly Candle[],
  timeframe: ChartTimeframe,
  log: (message: string) => void = (m) => console.warn(m),
): MarkerBuildResult<SeriesMarker<Time>> {
  const data = toCandlestickData(candles, timeframe);
  const result: MarkerBuildResult<SeriesMarker<Time>> = { markers: [], clippedBeforeRange: 0, unplotted: 0 };
  if (data.length === 0) {
    result.unplotted = events.length;
    return result;
  }
  const times = data.map((d) => d.time);
  const first = times[0]!;
  for (const event of events) {
    const target = toChartTime(event.asOf, timeframe) as string | number;
    if (target < first) {
      result.clippedBeforeRange += 1;
      continue;
    }
    // Última vela cuya hora/fecha es <= target.
    let anchor: string | number | undefined;
    for (const t of times) {
      if (t <= target) anchor = t;
      else break;
    }
    if (anchor === undefined) {
      result.unplotted += 1;
      continue;
    }
    const style = markerStyle(event);
    result.markers.push({ time: anchor as Time, position: style.position, color: style.color, shape: style.shape, text: style.text });
  }
  result.markers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  if (result.clippedBeforeRange > 0) {
    log(`[charts] ${result.clippedBeforeRange} evento(s) anteriores al historial disponible fueron omitidos.`);
  }
  return result;
}

/** SIGNAL_GENERATED a partir de resultados de core con señal direccional vigente en su `asOf`. */
export function eventsFromCoreResults(results: readonly CoreResultDTO[]): AnalyticMarkerEvent[] {
  const events: AnalyticMarkerEvent[] = [];
  for (const r of results) {
    if (r.status === 'UNAVAILABLE' || r.signal === 'NONE' || r.signal === 'HOLD') continue;
    events.push({
      category: 'SIGNAL_GENERATED',
      asOf: r.asOf,
      direction: r.signal === 'BUY' ? 'UP' : 'DOWN',
      strategy: r.strategy,
      coreId: r.coreId,
      label: r.coreId,
    });
  }
  return events;
}

/**
 * Los anuncios futuros no tienen vela en la escala temporal: se muestran como banner de catalizador.
 * Solo aplica si la fecha es posterior a `asOf` y cae dentro de la ventana de DTE (si se indica).
 */
export function catalystBanner(
  earningsDate: string | undefined,
  asOf: string,
  expirationDate?: string,
): CatalystBanner | null {
  if (!earningsDate || !/^\d{4}-\d{2}-\d{2}$/.test(earningsDate)) return null;
  const today = marketDateOf(asOf);
  if (earningsDate <= today) return null;
  if (expirationDate && earningsDate > expirationDate) return null;
  const daysRemaining = Math.round((Date.parse(`${earningsDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return {
    kind: 'EARNINGS',
    date: earningsDate,
    daysRemaining,
    text: `Catalizador: resultados (earnings) el ${earningsDate} — en ${daysRemaining} ${daysRemaining === 1 ? 'día' : 'días'}`,
  };
}

export const CATEGORY_LABELS: Readonly<Record<MarkerCategory, string>> = {
  SIGNAL_GENERATED: 'Señal generada',
  POSITION_OPENED: 'Posición abierta',
  POSITION_CLOSED: 'Posición cerrada',
  POSITION_EXPIRED: 'Posición vencida OTM',
  POSITION_ASSIGNED: 'Posición asignada',
};
