export interface MarketOptionQuote {
  symbol: string;
  underlying: string;
  strikeCents: number;
  expirationDate: string;
  optionType: 'CALL' | 'PUT';
  bidCents: number;
  askCents: number;
  midCents: number;
  /** Publicada por el proveedor; `null` si no la entrega (nunca un valor por defecto). */
  impliedVolatility: number | null;
  /** Publicado por el proveedor; `null` si no lo entrega. */
  delta: number | null;
  /** Instante original de la cotización publicado por el proveedor; `null` si no lo publica (nunca la hora de carga). */
  quoteObservedAt: string | null;
}

export interface MarketChainStrike {
  strikeCents: number;
  call: MarketOptionQuote;
  put: MarketOptionQuote;
}


// Mapeo puro de cotizaciones publicadas por un proveedor. Regla: nada se inventa. Sin bid/ask utilizables el
// contrato no existe en la cadena; IV y delta ausentes son `null` (no 0.28 ni ±0.5). Solo el modelo educativo
// BENCHMARK_MODEL (no live) usa números calculados, y se rotula como tal.

export const finite = (x: unknown): number | null => {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** bid/ask publicados y coherentes (ask > 0, bid >= 0, ask >= bid); si no, null. */
export function observedBidAsk(bid: unknown, ask: unknown): { bidCents: number; askCents: number; midCents: number } | null {
  const b = finite(bid), a = finite(ask);
  if (b === null || a === null || a <= 0 || b < 0 || a < b) return null;
  const bidCents = Math.round(b * 100), askCents = Math.round(a * 100);
  return { bidCents, askCents, midCents: Math.round((bidCents + askCents) / 2) };
}

const positiveOrNull = (x: unknown): number | null => { const n = finite(x); return n !== null && n > 0 ? Number(n.toFixed(4)) : null; };
const deltaOrNull = (x: unknown): number | null => { const n = finite(x); return n !== null && n >= -1 && n <= 1 ? n : null; };
/** Instante ISO publicado y válido; cualquier otra cosa es `null`. */
export const isoInstant = (s: unknown): string | null => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s)) ? s : null);
const isoDate = (s: unknown): string | null => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

export function mapYahooContract(c: any, underlying: string, optionType: 'CALL' | 'PUT'): MarketOptionQuote | null {
  const px = observedBidAsk(c?.bid, c?.ask);
  const strike = finite(c?.strike);
  const exp = finite(c?.expiration);
  if (!px || strike === null || strike <= 0 || exp === null || typeof c?.contractSymbol !== 'string') return null;
  return {
    symbol: c.contractSymbol, underlying, strikeCents: Math.round(strike * 100),
    expirationDate: new Date(exp * 1000).toISOString().slice(0, 10), optionType, ...px,
    impliedVolatility: positiveOrNull(c.impliedVolatility), delta: null, // Yahoo no publica delta
    quoteObservedAt: null,
  };
}

export function mapAlpacaSnapshot(occSymbol: string, snap: any, underlying: string): MarketOptionQuote | null {
  const m = /^([A-Z]+)(\d{6})([CP])(\d{8})$/.exec(occSymbol);
  const bp = snap?.latestQuote?.bp ?? snap?.latest_quote?.bp;
  const ap = snap?.latestQuote?.ap ?? snap?.latest_quote?.ap;
  const px = observedBidAsk(bp, ap);
  if (!m || !px) return null;
  const [, , exp, side, strikeRaw] = m as unknown as [string, string, string, string, string];
  const iv = snap?.impliedVolatility ?? snap?.implied_volatility ?? snap?.greeks?.impliedVolatility ?? snap?.greeks?.implied_volatility;
  const delta = snap?.greeks?.delta ?? snap?.delta;
  const t = snap?.latestQuote?.t ?? snap?.latest_quote?.t;
  return {
    symbol: occSymbol, underlying, strikeCents: Math.round(parseInt(strikeRaw, 10) / 10),
    expirationDate: `20${exp.slice(0, 2)}-${exp.slice(2, 4)}-${exp.slice(4, 6)}`, optionType: side === 'C' ? 'CALL' : 'PUT', ...px,
    impliedVolatility: positiveOrNull(iv), delta: deltaOrNull(delta),
    quoteObservedAt: isoInstant(t),
  };
}

export function mapWebullContract(item: any, underlying: string): MarketOptionQuote | null {
  // Rescue: OCC identity is checked against every static field the response actually publishes.
  const match = typeof item?.symbol === 'string' ? /^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/.exec(item.symbol) : null;
  if (!match || match[1] !== underlying.toUpperCase()) return null;
  const date = match[2]!;
  const occExpiration = '20' + date.slice(0, 2) + '-' + date.slice(2, 4) + '-' + date.slice(4, 6);
  if (!Number.isFinite(Date.parse(occExpiration)) || new Date(occExpiration).toISOString().slice(0, 10) !== occExpiration) return null;
  const occStrike = Number(match[4]) / 1000;
  const occSide = match[3] === 'C' ? 'CALL' : 'PUT';
  const strike = finite(item?.strike_price ?? item?.strikePrice ?? item?.strike) ?? occStrike;
  const exp = isoDate(item?.expiration_date ?? item?.expireDate) ?? occExpiration;
  const rawSide = item?.option_type ?? item?.direction ?? item?.optionType;
  const dir = rawSide === undefined ? occSide : String(rawSide).toUpperCase();
  const px = observedBidAsk(item?.bid, item?.ask);
  if (!px || strike <= 0 || strike !== occStrike || exp !== occExpiration || dir !== occSide) return null;
  const qt = finite(item?.quote_time);
  const quoteObservedAt = qt !== null && qt > 0 && Number.isSafeInteger(qt) && Number.isFinite(new Date(qt).getTime())
    ? new Date(qt).toISOString() : null;
  return {
    symbol: item.symbol, underlying, strikeCents: Math.round(strike * 100), expirationDate: exp, optionType: occSide, ...px,
    impliedVolatility: positiveOrNull(item?.imp_vol ?? item?.impliedVolatility ?? item?.iv ?? item?.greeks?.impliedVolatility ?? item?.greeks?.imp_vol ?? item?.greeks?.iv),
    delta: deltaOrNull(item?.delta ?? item?.greeks?.delta),
    quoteObservedAt,
  };
}

/**
 * Empareja por vencimiento y strike. `rows`: contratos con ambas patas observadas. `unpaired`: contratos cotizados
 * cuya pata opuesta no cotiza; se entregan aparte y la pata ausente no se crea ni se rellena.
 */
export function pairWithUnpaired(quotes: Iterable<MarketOptionQuote>): { rows: MarketChainStrike[]; unpaired: MarketOptionQuote[] } {
  const byKey = new Map<string, { call?: MarketOptionQuote; put?: MarketOptionQuote }>();
  for (const q of quotes) {
    const key = `${q.expirationDate}|${String(q.strikeCents).padStart(12, '0')}`;
    const e = byKey.get(key) ?? {};
    if (q.optionType === 'CALL') e.call = q; else e.put = q;
    byKey.set(key, e);
  }
  const rows: MarketChainStrike[] = [];
  const unpaired: MarketOptionQuote[] = [];
  for (const [, e] of [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (e.call && e.put) rows.push({ strikeCents: e.call.strikeCents, call: e.call, put: e.put });
    else unpaired.push((e.call ?? e.put)!);
  }
  return { rows, unpaired };
}

/** Solo contratos con ambas patas observadas (mismo vencimiento y strike); una pata ausente no se rellena. */
export function pairStrikes(quotes: Iterable<MarketOptionQuote>): MarketChainStrike[] {
  return pairWithUnpaired(quotes).rows;
}
