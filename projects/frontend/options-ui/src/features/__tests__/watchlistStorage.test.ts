// R1 · v2-watchlist-cotizaciones-autenticas (WLQ-01, WLQ-04): preferencias de Mis listas sin datos de mercado.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_WATCHLIST, WATCHLIST_STORAGE_KEY, normalizeSymbol, readWatchlist, writeWatchlist } from '../../screens/watchlistStorage';

const mem = (initial: Record<string, string> = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem: vi.fn((k: string) => (k in data ? data[k]! : null)),
    setItem: vi.fn((k: string, v: string) => { data[k] = v; }),
  };
};

describe('Lectura sin escritura (WLQ-01)', () => {
  it('sin lista guardada: símbolos de partida sin cifras y nada escrito', () => {
    const s = mem();
    const r = readWatchlist(s);
    expect(r.status).toBe('default');
    expect(r.entries).toEqual(DEFAULT_WATCHLIST);
    expect(JSON.stringify(r.entries)).not.toMatch(/baseSpot|changePercent|dayHigh|dayLow|volume|224\.23/);
    expect(s.setItem).not.toHaveBeenCalled();
  });

  it('lista vacía guardada se respeta (no se rellena con la de partida)', () => {
    const r = readWatchlist(mem({ [WATCHLIST_STORAGE_KEY]: '[]' }));
    expect(r).toMatchObject({ status: 'loaded', entries: [], writable: true });
  });

  it('formato legado: conserva símbolos personalizados, nombres y categorías, y descarta las cifras como cotización', () => {
    const legacy = JSON.stringify([
      { symbol: 'PLTR', name: 'Palantir', category: 'CUSTOM', baseSpot: 100, changePercent: 3.1, dayHigh: 101, dayLow: 99, volume: '1.2M' },
      { symbol: 'AAPL', name: 'Apple Inc.', category: 'TECH', baseSpot: 224.23, changePercent: 1.42 },
      { symbol: 'brk.b' },
    ]);
    const s = mem({ [WATCHLIST_STORAGE_KEY]: legacy });
    const r = readWatchlist(s);
    expect(r.status).toBe('loaded');
    expect(r.status === 'loaded' && r.legacyMarketFields).toBe(true);
    expect(r.entries).toEqual([
      { symbol: 'PLTR', name: 'Palantir', category: 'CUSTOM' },
      { symbol: 'AAPL', name: 'Apple Inc.', category: 'TECH' },
      { symbol: 'BRK.B', name: 'BRK.B', category: 'CUSTOM' },
    ]);
    expect(s.setItem).not.toHaveBeenCalled();
    expect(s.data[WATCHLIST_STORAGE_KEY]).toBe(legacy); // bytes intactos
  });

  it.each([
    ['JSON inválido', '{no es json', 0],
    ['objeto en vez de lista', '{"symbol":"AAPL"}', 0],
    ['elemento con símbolo inválido', '[{"symbol":"AAPL","category":"TECH"},{"symbol":"$$$"}]', 1],
    ['categoría desconocida', '[{"symbol":"AAPL","category":"CRYPTO"}]', 0],
    ['nombre no textual', '[{"symbol":"AAPL","name":42}]', 0],
    ['elemento null', '[null,{"symbol":"MSFT"}]', 1],
  ])('%s: no recuperable, se conserva el original y se bloquea la escritura', (_n, raw, recovered) => {
    const s = mem({ [WATCHLIST_STORAGE_KEY]: raw });
    const r = readWatchlist(s);
    expect(r.status).toBe('unrecoverable');
    expect(r.writable).toBe(false);
    expect(r.entries).toHaveLength(recovered);
    expect(s.setItem).not.toHaveBeenCalled();
    expect(s.data[WATCHLIST_STORAGE_KEY]).toBe(raw);
  });

  it('almacenamiento que falla al leer o inexistente: aviso y sin escritura', () => {
    expect(readWatchlist({ getItem: () => { throw new Error('SecurityError'); } }).status).toBe('storage-unavailable');
    expect(readWatchlist(null)).toMatchObject({ status: 'storage-unavailable', writable: false });
  });

  it('duplicados se deduplican sin perder el primero', () => {
    const r = readWatchlist(mem({ [WATCHLIST_STORAGE_KEY]: '[{"symbol":"AAPL","name":"A"},{"symbol":"aapl","name":"B"}]' }));
    expect(r.entries).toEqual([{ symbol: 'AAPL', name: 'A', category: 'CUSTOM' }]);
  });
});

describe('Escritura solo de preferencias (WLQ-04)', () => {
  it('guarda símbolo, nombre y categoría; ningún campo de mercado; recarga idéntica', () => {
    const s = mem();
    const entries = [{ symbol: 'PLTR', name: 'Palantir', category: 'CUSTOM' as const, baseSpot: 100 } as never];
    expect(writeWatchlist(entries, s)).toEqual({ ok: true });
    const saved = s.data[WATCHLIST_STORAGE_KEY]!;
    expect(JSON.parse(saved)).toEqual([{ symbol: 'PLTR', name: 'Palantir', category: 'CUSTOM' }]);
    expect(saved).not.toMatch(/baseSpot|price|spot|change|volume|observedAt/i);
    expect(readWatchlist(s)).toMatchObject({ status: 'loaded', legacyMarketFields: false, entries: [{ symbol: 'PLTR' }] });
  });

  it('error de cuota: devuelve la causa sin lanzar', () => {
    const r = writeWatchlist(DEFAULT_WATCHLIST, { setItem: () => { throw new DOMException('QuotaExceededError', 'QuotaExceededError'); } });
    expect(r).toEqual({ ok: false, reason: 'QuotaExceededError' });
  });
});

describe('Símbolos', () => {
  it.each([['pltr', 'PLTR'], [' brk.b ', 'BRK.B'], ['BF-B', 'BF-B'], ['', null], ['1ABC', null], ['A B', null], ['<script>', null]])('%s → %s', (raw, want) => {
    expect(normalizeSymbol(raw)).toBe(want);
  });
});
