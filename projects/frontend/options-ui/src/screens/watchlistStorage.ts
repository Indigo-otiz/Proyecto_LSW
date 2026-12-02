// R1 · v2-watchlist-cotizaciones-autenticas (WLQ-01, WLQ-04): Mis listas guarda solo preferencias (símbolo, nombre,
// categoría). Los campos financieros de versiones anteriores (baseSpot, changePercent, dayHigh, dayLow, volume) se
// ignoran como cotizaciones y no se vuelven a escribir. Leer no modifica el almacenamiento; si la lista guardada no se
// puede recuperar íntegra, se conservan sus bytes y se bloquean las escrituras sobre esa clave.

export const WATCHLIST_STORAGE_KEY = 'sixseven_user_watchlist';

export const WATCHLIST_CATEGORIES = ['ETF', 'TECH', 'SEMI', 'CONSUMER', 'CUSTOM'] as const;
export type WatchlistCategory = typeof WATCHLIST_CATEGORIES[number];

export interface WatchlistEntry {
  symbol: string;
  name: string;
  category: WatchlistCategory;
}

/** Símbolos de partida (sin cifras de mercado): solo se usan si no hay una lista guardada. */
export const DEFAULT_WATCHLIST: WatchlistEntry[] = [
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', category: 'ETF' },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust (Nasdaq 100)', category: 'ETF' },
  { symbol: 'AAPL', name: 'Apple Inc.', category: 'TECH' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', category: 'SEMI' },
  { symbol: 'TSLA', name: 'Tesla Inc.', category: 'CONSUMER' },
  { symbol: 'MSFT', name: 'Microsoft Corporation', category: 'TECH' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', category: 'TECH' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', category: 'SEMI' },
];

const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,14}$/;
export const normalizeSymbol = (raw: string): string | null => {
  const s = raw.trim().toUpperCase();
  return SYMBOL.test(s) ? s : null;
};

export type WatchlistLoad =
  /** Sin lista guardada: símbolos de partida; nada se escribe hasta una alta o baja explícita. */
  | { status: 'default'; entries: WatchlistEntry[]; writable: true }
  /** Lista recuperada íntegra (legado incluido); los campos financieros antiguos se descartan al proyectar. */
  | { status: 'loaded'; entries: WatchlistEntry[]; writable: true; legacyMarketFields: boolean }
  /** No recuperable íntegra: se muestran las entradas recuperables, se conserva el original y no se escribe. */
  | { status: 'unrecoverable'; entries: WatchlistEntry[]; writable: false; reason: string }
  /** El almacenamiento del navegador no está disponible. */
  | { status: 'storage-unavailable'; entries: WatchlistEntry[]; writable: false; reason: string };

const LEGACY_MARKET_FIELDS = ['baseSpot', 'changePercent', 'dayHigh', 'dayLow', 'volume'];

function projectEntry(raw: unknown): WatchlistEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const symbol = typeof r.symbol === 'string' ? normalizeSymbol(r.symbol) : null;
  if (!symbol) return null;
  if (r.name !== undefined && typeof r.name !== 'string') return null;
  if (r.category !== undefined && !WATCHLIST_CATEGORIES.includes(r.category as WatchlistCategory)) return null;
  return { symbol, name: typeof r.name === 'string' && r.name.trim() ? r.name : symbol, category: (r.category as WatchlistCategory | undefined) ?? 'CUSTOM' };
}

/** Lee las preferencias sin modificar el almacenamiento. */
export function readWatchlist(storage: Pick<Storage, 'getItem'> | null = safeLocalStorage()): WatchlistLoad {
  if (!storage) return { status: 'storage-unavailable', entries: DEFAULT_WATCHLIST, writable: false, reason: 'El almacenamiento del navegador no está disponible; la lista no se guardará.' };
  let raw: string | null;
  try { raw = storage.getItem(WATCHLIST_STORAGE_KEY); }
  catch { return { status: 'storage-unavailable', entries: DEFAULT_WATCHLIST, writable: false, reason: 'No se pudo leer el almacenamiento del navegador; la lista no se guardará.' }; }
  if (raw === null) return { status: 'default', entries: DEFAULT_WATCHLIST, writable: true };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { return { status: 'unrecoverable', entries: [], writable: false, reason: 'La lista guardada no es JSON válido. Se conserva sin cambios y no se guardarán modificaciones.' }; }
  if (!Array.isArray(parsed)) return { status: 'unrecoverable', entries: [], writable: false, reason: 'La lista guardada no tiene el formato esperado. Se conserva sin cambios y no se guardarán modificaciones.' };
  const entries: WatchlistEntry[] = [];
  let bad = 0;
  let legacy = false;
  for (const item of parsed) {
    const entry = projectEntry(item);
    if (!entry) { bad++; continue; }
    if (item && typeof item === 'object' && LEGACY_MARKET_FIELDS.some((k) => k in (item as object))) legacy = true;
    if (!entries.some((e) => e.symbol === entry.symbol)) entries.push(entry);
  }
  if (bad > 0) {
    return { status: 'unrecoverable', entries, writable: false,
      reason: `${bad} ${bad === 1 ? 'elemento' : 'elementos'} de la lista guardada no se pudieron leer. Se conserva el original y no se guardarán modificaciones para no perder símbolos.` };
  }
  return { status: 'loaded', entries, writable: true, legacyMarketFields: legacy };
}

/** Guarda solo preferencias. Devuelve el error si el navegador rechaza la escritura (p. ej. cuota). */
export function writeWatchlist(entries: WatchlistEntry[], storage: Pick<Storage, 'setItem'> | null = safeLocalStorage()): { ok: true } | { ok: false; reason: string } {
  if (!storage) return { ok: false, reason: 'El almacenamiento del navegador no está disponible.' };
  try {
    storage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(entries.map(({ symbol, name, category }) => ({ symbol, name, category }))));
    return { ok: true };
  } catch (err) {
    // DOMException (p. ej. QuotaExceededError) no siempre hereda de Error: se lee su nombre o mensaje tal cual.
    const e = err as { name?: unknown; message?: unknown } | null;
    const reason = (typeof e?.message === 'string' && e.message) || (typeof e?.name === 'string' && e.name) || 'El navegador rechazó la escritura.';
    return { ok: false, reason };
  }
}

function safeLocalStorage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
