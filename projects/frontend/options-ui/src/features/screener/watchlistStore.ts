export const WATCHLIST_STORAGE_KEY = 'sixseven_c08_watchlists';
export const MAX_SYMBOLS_PER_WATCHLIST = 50;
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,19}$/;

export interface Watchlist {
  name: string;
  symbols: string[];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Separa por comas/espacios, pasa a mayúsculas, descarta símbolos inválidos y duplicados. */
export function normalizeSymbols(input: string): string[] {
  const out: string[] = [];
  for (const token of input.split(/[\s,;]+/)) {
    const s = token.trim().toUpperCase();
    if (SYMBOL_PATTERN.test(s) && !out.includes(s)) out.push(s);
    if (out.length >= MAX_SYMBOLS_PER_WATCHLIST) break;
  }
  return out;
}

function sanitize(raw: unknown): Watchlist[] {
  if (!Array.isArray(raw)) return [];
  const out: Watchlist[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const { name, symbols } = item as { name?: unknown; symbols?: unknown };
    if (typeof name !== 'string' || !name.trim() || !Array.isArray(symbols)) continue;
    const clean = normalizeSymbols(symbols.filter((s): s is string => typeof s === 'string').join(' '));
    if (clean.length > 0 && !out.some((w) => w.name === name.trim())) out.push({ name: name.trim(), symbols: clean });
  }
  return out;
}

/** El almacenamiento puede faltar o fallar (modo privado): la pantalla debe funcionar igual. */
export function loadWatchlists(storage: StorageLike | null = defaultStorage()): Watchlist[] {
  try {
    const text = storage?.getItem(WATCHLIST_STORAGE_KEY);
    return text ? sanitize(JSON.parse(text)) : [];
  } catch {
    return [];
  }
}

function persist(list: Watchlist[], storage: StorageLike | null): boolean {
  try {
    if (!storage) return false;
    storage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function saveWatchlist(
  name: string,
  symbols: readonly string[],
  storage: StorageLike | null = defaultStorage(),
): { ok: boolean; watchlists: Watchlist[]; reason?: string } {
  const clean = normalizeSymbols(symbols.join(' '));
  const trimmed = name.trim();
  const current = loadWatchlists(storage);
  if (!trimmed) return { ok: false, watchlists: current, reason: 'La watchlist necesita un nombre' };
  if (clean.length === 0) return { ok: false, watchlists: current, reason: 'La watchlist necesita al menos un símbolo válido' };
  const next = [...current.filter((w) => w.name !== trimmed), { name: trimmed, symbols: clean }];
  const ok = persist(next, storage);
  return ok ? { ok, watchlists: next } : { ok, watchlists: current, reason: 'No se pudo guardar en el almacenamiento local' };
}

export function deleteWatchlist(name: string, storage: StorageLike | null = defaultStorage()): Watchlist[] {
  const next = loadWatchlists(storage).filter((w) => w.name !== name);
  persist(next, storage);
  return next;
}
