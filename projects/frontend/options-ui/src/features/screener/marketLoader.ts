import type { ApiClient } from '../../services/api';
import type { OptionQuote } from '../../types';
import { marketDateOf } from '../charts/markerAdapter';
import {
  DTE_MAX, DTE_MIN,
  type BundleChainCoverage, type ChainRowInput, type ChainUnavailable, type MarketBundle,
} from './screenerTypes';

type MarketApi = Pick<ApiClient, 'getCandles' | 'getSpotQuote' | 'getChainData'>;

const DAY_MS = 86_400_000;
/** Días naturales de velas diarias que se solicitan (≈ 300 sesiones); el límite de umbrales de INDICADORES depende de él. */
export const DAILY_HISTORY_DAYS = 440;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day: string, n: number) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);
const validInstant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
/** Motivo y, si el proveedor está bloqueado por cuota, instante de reanudación. */
const tag = (f: { reasonCode?: string; retryAt?: string }) => (f.reasonCode ? ` (${f.reasonCode}${f.retryAt ? `, se reanuda ${f.retryAt}` : ''})` : '');

/**
 * Rango preliminar de vencimientos (contrato C-5): de `R+(DTE_MIN−1)` a `R+(DTE_MAX+1)` en días calendario, con `R` la
 * fecha de mercado de Nueva York al iniciar la carga. El filtro exacto de DTE lo aplica `pickCandidate` con el corte final.
 */
export function preliminaryExpirationRange(startedAt: string, band: { dteMin: number; dteMax: number } = { dteMin: DTE_MIN, dteMax: DTE_MAX }): { reference: string; from: string; to: string } {
  const reference = marketDateOf(startedAt);
  return { reference, from: addDays(reference, band.dteMin - 1), to: addDays(reference, band.dteMax + 1) };
}

/** Estado de la cadena de un activo para la interfaz: los cuatro estados permanecen distinguibles (MDS-08). */
export interface ChainStateView {
  state: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN' | 'UNAVAILABLE';
  label: string;
  detail: string;
  /** INCOMPLETE o UNKNOWN: un candidato es provisional y la ausencia de candidato no es exhaustiva (MDS-10). */
  provisional: boolean;
  retryAt: string | null;
}

const COVERAGE_REASON: Record<string, string> = {
  PAGE_LIMIT_REACHED: 'se alcanzó el máximo de páginas y quedaron contratos sin recibir',
  RANGE_EXCEEDED: 'el corte de la carga quedó fuera del rango de vencimientos pedido',
  NOT_DECLARED: 'la respuesta no declaró su cobertura',
};

/** Presentación de la cobertura de un bundle. `null` si el bundle no la declara (p. ej. dobles de prueba anteriores). */
export function chainStateOf(bundle: Pick<MarketBundle, 'chainCoverage' | 'chainUnavailable'>): ChainStateView | null {
  const c = bundle.chainCoverage, u = bundle.chainUnavailable;
  if (c) {
    const received = `${c.contractsReceived} contratos recibidos para ${c.expirationFrom} a ${c.expirationTo}`;
    if (c.status === 'COMPLETE') return { state: 'COMPLETE', label: 'cadena completa', detail: received, provisional: false, retryAt: null };
    if (c.status === 'INCOMPLETE') return { state: 'INCOMPLETE', label: 'cadena incompleta', detail: `${COVERAGE_REASON[c.reason ?? ''] ?? 'cobertura parcial'}; ${received}`, provisional: true, retryAt: null };
    return { state: 'UNKNOWN', label: 'cobertura desconocida', detail: `${COVERAGE_REASON[c.reason ?? ''] ?? 'el proveedor no permite comprobar si entregó todos los contratos'}; ${received}`, provisional: true, retryAt: null };
  }
  if (u) return { state: 'UNAVAILABLE', label: 'cadena no disponible', detail: `${u.reasonCode}${u.retryAt ? `, se reanuda ${u.retryAt}` : ''}: ${u.message}`, provisional: false, retryAt: u.retryAt };
  return null;
}

/**
 * Carga los datos REALES de un activo desde options_api (velas, spot y cadena) con el proveedor activo de cada
 * capacidad. Lo que falla se declara en `errors`; no se rellena con valores de ejemplo.
 * Corte de la carga (contrato C-1): `fetchedAt = max(reloj al terminar, capturedAt del spot de esta carga)`, fijado una vez.
 */
export async function loadMarketBundle(
  api: MarketApi,
  symbol: string,
  clock: () => string,
  targetExpiration?: string | null,
  /** Banda DTE vigente (configurada para Estrategia propia); sin ella, 30–45. Fija el rango de vencimientos que se pide. */
  band?: { dteMin: number; dteMax: number },
): Promise<MarketBundle> {
  const sym = symbol.trim().toUpperCase();
  const errors: string[] = [];
  const startedAt = clock();
  const baseRange = preliminaryExpirationRange(startedAt, band);
  const range = targetExpiration && /^\d{4}-\d{2}-\d{2}$/.test(targetExpiration)
    ? {
        reference: baseRange.reference,
        from: targetExpiration < baseRange.from ? targetExpiration : baseRange.from,
        to: targetExpiration > baseRange.to ? targetExpiration : baseRange.to,
      }
    : baseRange;
  const startIso = new Date(Date.parse(startedAt) - DAILY_HISTORY_DAYS * DAY_MS).toISOString();

  const [candlesRes, spotRes] = await Promise.all([
    // El proveedor entrega primero las barras más antiguas. Cubrir ambos extremos del intervalo.
    api.getCandles(sym, '1Day', { start: startIso, limit: DAILY_HISTORY_DAYS + 1 }),
    api.getSpotQuote(sym),
  ]);

  // Spot: instantes originales, sin recortar. Sin procedencia, o con una observación posterior a su propia captura, no hay spot.
  let spot: MarketBundle['spot'] = null;
  const d = spotRes.success ? spotRes.data : undefined;
  if (!d || !(d.spotPriceUSD > 0)) {
    errors.push(`Cotización spot no disponible${tag(spotRes)}: ${spotRes.error ?? 'sin detalle'}`);
  } else if (!d.priceBasis || !d.feed || !validInstant(d.observedAt) || !validInstant(d.capturedAt)) {
    errors.push('Cotización spot no disponible: el proveedor no entregó la base del precio, el feed o las fechas originales');
  } else if (Date.parse(d.observedAt) > Date.parse(d.capturedAt)) {
    errors.push(`Cotización spot incoherente: la observación (${d.observedAt}) es posterior a su captura (${d.capturedAt}); no se recorta ni se usa`);
  } else {
    spot = {
      price: d.spotPriceUSD, source: d.source, observedAt: d.observedAt,
      priceBasis: d.priceBasis, feed: d.feed,
      tradeObservedAt: d.tradeObservedAt ?? null, quoteObservedAt: d.quoteObservedAt ?? null,
      capturedAt: d.capturedAt,
    };
  }

  const chain: ChainRowInput[] = [];
  let chainSource: string | null = null;
  let chainCoverage: BundleChainCoverage | null = null;
  let chainUnavailable: ChainUnavailable | null = null;
  if (spot) {
    const chainRes = await api.getChainData(sym, spot.price, undefined, undefined, { from: range.from, to: range.to });
    if (chainRes.success) {
      chainSource = chainRes.source;
      let withoutGreeks = 0;
      // Filas emparejadas y contratos sin pata opuesta: el mismo filtro de IV y Delta publicados para todos.
      const quotes: OptionQuote[] = [...chainRes.rows.flatMap((row) => [row.call, row.put]), ...(chainRes.unpaired ?? [])];
      for (const q of quotes) {
        // IV/delta no publicados por el proveedor: no se escanean ni se sustituyen por valores supuestos.
        if (q.iv === null || q.delta === null) { withoutGreeks++; continue; }
        chain.push({
          strike: q.strike,
          expiration: q.expiration,
          optionType: q.optionType,
          symbol: q.symbol,
          bid: q.bid,
          ask: q.ask,
          mid: q.mid,
          iv: q.iv,
          delta: q.delta,
          quoteObservedAt: q.quoteObservedAt ?? null,
        });
      }
      if (withoutGreeks > 0) errors.push(`${withoutGreeks} contratos sin IV/delta publicados por el proveedor se omitieron del escaneo`);
      const c = chainRes.coverage;
      // Sin cobertura declarada por el backend no se presume completa.
      chainCoverage = {
        status: c?.status ?? 'UNKNOWN',
        ...(c ? (c.reason === 'PAGE_LIMIT_REACHED' ? { reason: 'PAGE_LIMIT_REACHED' as const } : {}) : { reason: 'NOT_DECLARED' as const }),
        provider: chainRes.provider ?? null,
        expirationFrom: range.from, expirationTo: range.to,
        contractsReceived: c?.contractsReceived ?? 0, withoutQuote: c?.withoutQuote ?? 0,
        withoutGreeks: c?.withoutGreeks ?? withoutGreeks, unpaired: c?.unpaired ?? 0,
      };
    } else {
      errors.push(`Cadena de opciones no disponible${tag(chainRes)}: ${chainRes.error ?? 'sin detalle'}`);
      chainUnavailable = { reasonCode: chainRes.reasonCode ?? 'UNKNOWN', provider: chainRes.provider ?? null, retryAt: chainRes.retryAt ?? null, message: chainRes.error ?? 'sin detalle' };
    }
  } else {
    chainUnavailable = { reasonCode: 'SPOT_UNAVAILABLE', provider: null, retryAt: spotRes.retryAt ?? null, message: 'La cadena no se consultó porque no hay cotización spot' };
  }

  if (!candlesRes.success || candlesRes.bars.length === 0) {
    errors.push(`Velas no disponibles${tag(candlesRes)}: ${candlesRes.error ?? 'respuesta vacía'}`);
  } else if (candlesRes.source === 'FALLBACK') {
    errors.push('Las velas provienen de un respaldo (FALLBACK) y no se tratan como datos reales');
  }

  // Corte único de la carga. Solo participa el `capturedAt` del spot válido de esta misma carga.
  const endedAt = clock();
  const fetchedAt = spot && Date.parse(spot.capturedAt) > Date.parse(endedAt) ? spot.capturedAt : endedAt;

  // Si el corte se aleja más de un día de la fecha de referencia, la ventana exacta puede quedar fuera del rango pedido.
  if (chainCoverage && Math.abs(dayMs(marketDateOf(fetchedAt)) - dayMs(range.reference)) > DAY_MS) {
    chainCoverage = { ...chainCoverage, status: 'INCOMPLETE', reason: 'RANGE_EXCEEDED' };
    errors.push(`El corte de la carga (${marketDateOf(fetchedAt)}) quedó fuera de la cobertura temporal pedida para la cadena (referencia ${range.reference}); los resultados son provisionales`);
  }

  return {
    symbol: sym,
    fetchedAt,
    candles: candlesRes.success && candlesRes.bars.length > 0
      // Procedencia solo si el backend la informó: sin `source`/`asOf` no se atribuye proveedor ni corte (fetchedAt es la fecha local de carga).
      ? { bars: candlesRes.bars, timeframe: '1Day', ...(candlesRes.source ? { source: candlesRes.source } : {}), ...(candlesRes.asOf ? { asOf: candlesRes.asOf } : {}) }
      : null,
    spot,
    chain,
    chainSource,
    chainCoverage,
    chainUnavailable,
    errors,
  };
}
