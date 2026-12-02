import { describe, it, expect } from 'vitest';
import {
  WATCHLIST_STORAGE_KEY,
  deleteWatchlist,
  loadWatchlists,
  normalizeSymbols,
  saveWatchlist,
} from '../screener/watchlistStore';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k]! : null),
    setItem: (k: string, v: string) => { data[k] = v; },
  };
}

describe('watchlistStore (task 4.3)', () => {
  it('normaliza símbolos: mayúsculas, separadores, duplicados e inválidos', () => {
    expect(normalizeSymbols('aapl, msft  nvda;AAPL  1BAD  BRK.B')).toEqual(['AAPL', 'MSFT', 'NVDA', 'BRK.B']);
    expect(normalizeSymbols('')).toEqual([]);
  });

  it('guarda y recupera watchlists personalizadas en localStorage', () => {
    const st = memoryStorage();
    const saved = saveWatchlist('Tecnología', ['aapl', 'msft'], st);
    expect(saved.ok).toBe(true);
    expect(JSON.parse(st.data[WATCHLIST_STORAGE_KEY]!)).toEqual([{ name: 'Tecnología', symbols: ['AAPL', 'MSFT'] }]);
    expect(loadWatchlists(st)).toEqual([{ name: 'Tecnología', symbols: ['AAPL', 'MSFT'] }]);
    // misma clave reemplaza; otra añade
    saveWatchlist('Tecnología', ['NVDA'], st);
    saveWatchlist('ETFs', ['SPY'], st);
    expect(loadWatchlists(st).map((w) => [w.name, w.symbols.join(',')])).toEqual([['Tecnología', 'NVDA'], ['ETFs', 'SPY']]);
  });

  it('elimina una watchlist', () => {
    const st = memoryStorage();
    saveWatchlist('A', ['SPY'], st);
    saveWatchlist('B', ['QQQ'], st);
    expect(deleteWatchlist('A', st).map((w) => w.name)).toEqual(['B']);
    expect(loadWatchlists(st).map((w) => w.name)).toEqual(['B']);
  });

  it('rechaza nombre vacío o ausencia de símbolos válidos sin escribir', () => {
    const st = memoryStorage();
    expect(saveWatchlist('  ', ['SPY'], st)).toMatchObject({ ok: false });
    expect(saveWatchlist('X', ['!!'], st)).toMatchObject({ ok: false });
    expect(Object.keys(st.data)).toEqual([]);
  });

  it('datos corruptos o almacenamiento que falla no rompen la pantalla', () => {
    expect(loadWatchlists(memoryStorage({ [WATCHLIST_STORAGE_KEY]: '{no-json' }))).toEqual([]);
    expect(loadWatchlists(memoryStorage({ [WATCHLIST_STORAGE_KEY]: JSON.stringify([{ name: 1 }, null, { name: 'ok', symbols: ['spy', 7] }]) })))
      .toEqual([{ name: 'ok', symbols: ['SPY'] }]);
    const failing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(loadWatchlists(failing)).toEqual([]);
    expect(saveWatchlist('A', ['SPY'], failing)).toMatchObject({ ok: false });
    expect(loadWatchlists(null)).toEqual([]);
    expect(saveWatchlist('A', ['SPY'], null).ok).toBe(false);
  });
});
