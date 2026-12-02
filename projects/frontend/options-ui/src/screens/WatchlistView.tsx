import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { TradingViewChart } from '../components/TradingViewChart';
import { IconClose } from '../components/icons';
import type { MarketFailure } from '../types';
import { normalizeSymbol, readWatchlist, writeWatchlist, type WatchlistCategory, type WatchlistEntry } from './watchlistStorage';

export type { WatchlistEntry } from './watchlistStorage';

export interface WatchlistViewProps {
  onNavigateToChain: (symbol: string) => void;
  onNavigateToAnalysis: (symbol: string) => void;
}

// R1 · v2-watchlist-cotizaciones-autenticas (WLQ-02…05). Cada tarjeta consulta la cotización existente
// (getSpotQuote sin proveedor explícito: el servidor usa el activo de QUOTE del almacén) y presenta solo lo que acepta su
// validación compartida (R2, frontend-market-quotes). Nada se calcula, se recuerda como precio ni se toma de TradingView.
type QuoteData = { price: number; source: string; provider?: string; observedAt: string; priceBasis?: string; feed?: string };
type QuoteState =
  | { status: 'queued' | 'loading' }
  | { status: 'ok'; data: QuoteData }
  | { status: 'error'; message: string; failure: MarketFailure }
  | { status: 'paused' };
type Pause = { until: number; retryAt: string; provider?: string };

/** Máximo de solicitudes simultáneas de esta vista (sin polling: solo carga, altas y «Actualizar»). */
export const MAX_CONCURRENT_QUOTES = 2;

const age = (iso: string) => {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  return min < 1 ? ' (hace menos de 1 min)' : min < 60 ? ` (hace ${min} min)` : min < 1440 ? ` (hace ${Math.floor(min / 60)} h)` : ` (hace ${Math.floor(min / 1440)} d)`;
};
/** Causa tal como llegó: rechazo local de validación, motivo del servidor o error de consulta sin clasificar. */
const causeOf = (q: { message: string; failure: MarketFailure }) =>
  q.failure.localRejection ? q.message
    : q.failure.reasonCode ? `${q.message} · Motivo del servidor: ${q.failure.reasonCode}${q.failure.provider ? ` (${q.failure.provider})` : ''}`
      : `Error de consulta: ${q.message}`;

export const WatchlistView: React.FC<WatchlistViewProps> = ({
  onNavigateToChain,
  onNavigateToAnalysis,
}) => {
  const { selectedSymbol, setSelectedSymbol, api, datastore } = useApp();
  const [initial] = useState(() => readWatchlist());
  const [items, setItems] = useState<WatchlistEntry[]>(initial.entries);
  const [saveError, setSaveError] = useState<string | null>(null);
  const canEdit = initial.status !== 'unrecoverable';

  const [activeCategory, setActiveCategory] = useState<'ALL' | WatchlistCategory>('ALL');
  const [newTickerInput, setNewTickerInput] = useState<string>('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [previewSymbol, setPreviewSymbol] = useState<string>(selectedSymbol || 'AAPL');

  // ---- Cotizaciones en memoria, ligadas al almacén (WLQ-02, WLQ-04) ----
  const [quotes, setQuotes] = useState<{ ctx: string; bySymbol: Record<string, QuoteState> }>({ ctx: datastore, bySymbol: {} });
  const quotesNow = quotes.ctx === datastore ? quotes.bySymbol : {};
  const [pause, setPause] = useState<Pause | null>(null);
  const gen = useRef(0);
  const ctxRef = useRef(datastore);
  const queue = useRef<string[]>([]);
  const pending = useRef(new Set<string>()); // en vuelo en la generación vigente (deduplicación)
  const active = useRef(0); // solicitudes de red abiertas, de cualquier generación
  const symbolsRef = useRef(items.map((i) => i.symbol));
  const pauseRef = useRef<Pause | null>(null);
  symbolsRef.current = items.map((i) => i.symbol);

  const setQuote = (symbol: string, state: QuoteState | null) => {
    const ctx = ctxRef.current;
    setQuotes((prev) => {
      const base = prev.ctx === ctx ? prev.bySymbol : {};
      const next = { ...base };
      if (state) next[symbol] = state; else delete next[symbol];
      return { ctx, bySymbol: next };
    });
  };

  const paused = () => pauseRef.current !== null && Date.now() < pauseRef.current.until;

  const pump = () => {
    while (active.current < MAX_CONCURRENT_QUOTES && queue.current.length > 0) {
      if (paused()) {
        for (const s of queue.current) setQuote(s, { status: 'paused' });
        queue.current = [];
        return;
      }
      const symbol = queue.current.shift()!;
      if (!symbolsRef.current.includes(symbol)) continue; // dado de baja mientras esperaba
      const g = gen.current;
      pending.current.add(symbol);
      active.current++;
      setQuote(symbol, { status: 'loading' });
      api.getSpotQuote(symbol).then(
        (res) => {
          active.current--;
          if (gen.current !== g) { pump(); return; } // otro almacén, desmontaje o recarga: se descarta
          pending.current.delete(symbol);
          if (!symbolsRef.current.includes(symbol)) { pump(); return; } // baja durante la consulta
          if (res.success && res.data) {
            setQuote(symbol, { status: 'ok', data: {
              price: res.data.spotPriceUSD, source: res.data.source, provider: res.data.provider,
              observedAt: res.data.observedAt ?? res.data.timestamp, priceBasis: res.data.priceBasis, feed: res.data.feed,
            } });
          } else {
            const failure: MarketFailure = {
              ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}), ...(res.provider ? { provider: res.provider } : {}),
              ...(res.retryAt ? { retryAt: res.retryAt } : {}), ...(res.localRejection ? { localRejection: res.localRejection } : {}),
            };
            setQuote(symbol, { status: 'error', message: res.error ?? 'Cotización no disponible', failure });
            const until = res.retryAt ? Date.parse(res.retryAt) : Number.NaN;
            if (Number.isFinite(until) && until > Date.now()) {
              // Cuota: ninguna consulta antes del instante declarado; al llegar no se reintenta sola.
              const p: Pause = { until, retryAt: res.retryAt!, ...(res.provider ? { provider: res.provider } : {}) };
              pauseRef.current = p;
              setPause(p);
            }
          }
          pump();
        },
        (err: unknown) => {
          active.current--;
          if (gen.current !== g) { pump(); return; }
          pending.current.delete(symbol);
          if (symbolsRef.current.includes(symbol)) setQuote(symbol, { status: 'error', message: err instanceof Error ? err.message : 'Error de consulta', failure: {} });
          pump();
        },
      );
    }
  };

  const enqueue = (symbols: string[]) => {
    for (const s of symbols) {
      if (pending.current.has(s) || queue.current.includes(s)) continue; // deduplicación por símbolo y contexto
      queue.current.push(s);
      setQuote(s, { status: 'queued' });
    }
    pump();
  };

  // Carga inicial y cambio de almacén: nueva generación, precios anteriores invalidados. Un repintado no consulta.
  useEffect(() => {
    gen.current++;
    ctxRef.current = datastore;
    queue.current = [];
    pending.current = new Set();
    setQuotes({ ctx: datastore, bySymbol: {} });
    enqueue(symbolsRef.current);
    return () => { gen.current++; queue.current = []; };
  }, [datastore]);

  // Fin de la pausa por cuota: solo se rehabilita «Actualizar»; no hay reintento automático.
  useEffect(() => {
    if (!pause) return undefined;
    const t = setTimeout(() => { pauseRef.current = null; setPause(null); }, Math.max(0, pause.until - Date.now()));
    return () => clearTimeout(t);
  }, [pause]);

  const persist = (next: WatchlistEntry[]) => {
    if (!initial.writable) return;
    const r = writeWatchlist(next);
    setSaveError(r.ok ? null : `No se pudo guardar la lista: ${r.reason}. Los cambios solo duran en esta sesión.`);
  };

  const handleAddTicker = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    const sym = normalizeSymbol(newTickerInput);
    if (!sym) { setInputError('Escribe un símbolo válido (letras, números, punto o guion).'); return; }
    setInputError(null);
    setNewTickerInput('');
    setPreviewSymbol(sym);
    if (items.some((i) => i.symbol === sym)) return;
    const next: WatchlistEntry[] = [{ symbol: sym, name: sym, category: 'CUSTOM' }, ...items];
    symbolsRef.current = next.map((i) => i.symbol);
    setItems(next);
    persist(next);
    enqueue([sym]);
  };

  const handleRemoveTicker = (sym: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canEdit) return;
    const next = items.filter((i) => i.symbol !== sym);
    symbolsRef.current = next.map((i) => i.symbol);
    queue.current = queue.current.filter((s) => s !== sym);
    setItems(next);
    setQuote(sym, null);
    persist(next);
  };

  const handleRefresh = () => {
    if (paused()) return;
    enqueue(items.map((i) => i.symbol));
  };

  const handleSelectSymbol = (sym: string) => {
    setPreviewSymbol(sym);
    setSelectedSymbol(sym);
  };

  const filteredItems = items.filter((item) => {
    if (activeCategory === 'ALL') return true;
    return item.category === activeCategory;
  });
  const refreshBlocked = pause !== null;

  return (
    <div className="space-y-6">
      {/* Header and Add Bar */}
      <div className="bg-ss-panel border border-ss-border rounded-lg p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold tabular-nums tracking-tight text-ss-text uppercase">
                Listas de Seguimiento (Watchlists)
              </h2>
              <Badge variant="brand" size="sm">
                {items.length} ACTIVOS
              </Badge>
            </div>
            <p className="text-xs text-ss-subtle mt-1 tabular-nums">
              Cotización spot del proveedor activo y acceso directo a Cadenas de Opciones y Simulador.
            </p>
          </div>

          {/* Quick Add Form */}
          <div className="flex flex-col items-start gap-1 md:items-end">
            <form onSubmit={handleAddTicker} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Añadir ticker"
                value={newTickerInput}
                onChange={(e) => { setNewTickerInput(e.target.value.toUpperCase()); setInputError(null); }}
                placeholder="Añadir Ticker (ej. PLTR, COIN)"
                disabled={!canEdit}
                className="bg-ss-bg border border-ss-border text-xs tabular-nums text-ss-text rounded px-3 py-2 w-52 focus:outline-none focus:border-ss-brand"
              />
              <Button type="submit" variant="primary" size="sm" className="text-xs" disabled={!canEdit}>
                + Añadir
              </Button>
              <Button type="button" variant="outline" size="sm" className="text-xs" onClick={handleRefresh} disabled={refreshBlocked}
                title={refreshBlocked ? 'En pausa por cuota del proveedor' : 'Volver a consultar las cotizaciones'}>
                Actualizar cotizaciones
              </Button>
            </form>
            {inputError && <p role="alert" className="text-[11px] text-ss-error">{inputError}</p>}
          </div>
        </div>

        {/* Avisos de almacenamiento y cuota (WLQ-01, WLQ-04) */}
        {(initial.status === 'unrecoverable' || initial.status === 'storage-unavailable') && (
          <p role="alert" data-testid="watchlist-storage-warning" className="mt-3 rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs text-ss-text">
            {initial.reason}
          </p>
        )}
        {initial.status === 'loaded' && initial.legacyMarketFields && (
          <p role="status" data-testid="watchlist-legacy-note" className="mt-3 text-xs text-ss-muted">
            Las cifras guardadas por versiones anteriores ya no se muestran como precios: cada símbolo se consulta al proveedor.
          </p>
        )}
        {saveError && <p role="alert" className="mt-3 text-xs text-ss-error">{saveError}</p>}
        {pause && (
          <p role="status" data-testid="watchlist-quota-pause" className="mt-3 rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs text-ss-text">
            Cotizaciones en pausa por cuota {pause.provider ? `de ${pause.provider}` : 'del proveedor (no identificado en la respuesta)'} hasta {pause.retryAt}. No se consultará antes; después usa «Actualizar cotizaciones».
          </p>
        )}

        {/* Category Filter Pills */}
        <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-ss-border/60 text-xs tabular-nums">
          <span className="text-ss-subtle text-[11px] mr-1 uppercase">Filtro:</span>
          {[
            { id: 'ALL', label: 'Todos' },
            { id: 'ETF', label: 'ETFs' },
            { id: 'TECH', label: 'Mega-Cap Tech' },
            { id: 'SEMI', label: 'Semiconductores' },
            { id: 'CONSUMER', label: 'Consumo & Automotriz' },
            { id: 'CUSTOM', label: 'Personalizados' },
          ].map((cat) => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id as 'ALL' | WatchlistCategory)}
              className={`px-2.5 py-1 rounded text-xs transition-colors ${
                activeCategory === cat.id
                  ? 'bg-ss-brand text-ss-onBrand font-bold'
                  : 'bg-ss-bg text-ss-muted hover:text-ss-text border border-ss-border'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {/* Watchlist Grid / Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {filteredItems.map((item) => {
          const isSelected = previewSymbol === item.symbol;
          const q = quotesNow[item.symbol];
          const busy = !q || q.status === 'queued' || q.status === 'loading';
          return (
            <div
              key={item.symbol}
              data-testid={`watchlist-card-${item.symbol}`}
              aria-busy={busy}
              onClick={() => handleSelectSymbol(item.symbol)}
              className={`p-3.5 rounded-lg border cursor-pointer transition-all ${
                isSelected
                  ? 'bg-ss-raised border-ss-brand shadow-sm ring-1 ring-ss-brand/40'
                  : 'bg-ss-panel border-ss-border hover:border-ss-border/80 hover:bg-ss-raised/40'
              }`}
            >
              <div className="flex items-start justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-bold tabular-nums text-ss-text">{item.symbol}</span>
                    <span className="text-[10px] tabular-nums px-1.5 py-0.2 rounded bg-ss-bg text-ss-subtle border border-ss-border/40">
                      {item.category}
                    </span>
                  </div>
                  <p className="text-[11px] text-ss-subtle truncate max-w-[140px] mt-0.5">{item.name}</p>
                </div>
                <button
                  type="button"
                  onClick={(e) => handleRemoveTicker(item.symbol, e)}
                  title="Eliminar de watchlist"
                  aria-label={`Eliminar ${item.symbol} de la watchlist`}
                  disabled={!canEdit}
                  className="text-ss-subtle hover:text-ss-error text-xs px-1"
                >
                  <IconClose className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Cotización verificable o «No disponible» con su causa (WLQ-02, WLQ-03) */}
              <div className="mt-3 pt-2 border-t border-ss-border/40 space-y-1" data-testid={`watchlist-quote-${item.symbol}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="whitespace-nowrap text-base font-bold tabular-nums text-ss-text"data-testid={`watchlist-price-${item.symbol}`}>
                    {busy ? 'Consultando…' : q.status === 'ok' ? `$${q.data.price.toFixed(2)}` : q.status === 'paused' ? 'En pausa' : 'No disponible'}
                  </span>
                  <span className="text-[11px] tabular-nums text-ss-muted">Variación diaria: no disponible</span>
                </div>
                {q?.status === 'ok' && (
                  <p className="text-[11px] leading-snug text-ss-muted [overflow-wrap:anywhere]">
                    {q.data.source} · {q.data.provider ? `proveedor ${q.data.provider}` : 'proveedor no informado'} · observado {q.data.observedAt}{age(q.data.observedAt)} · base {q.data.priceBasis ?? 'no informada'} · feed {q.data.feed ?? 'no informado'}
                  </p>
                )}
                {q?.status === 'error' && (
                  <p className="text-[11px] leading-snug text-ss-muted [overflow-wrap:anywhere]" data-testid={`watchlist-cause-${item.symbol}`}>{causeOf(q)}</p>
                )}
                {q?.status === 'paused' && <p className="text-[11px] text-ss-muted">Pendiente: el proveedor está en pausa por cuota.</p>}
              </div>

              {/* Action Buttons (mismos destinos; no transfieren precio) */}
              <div className="grid grid-cols-2 gap-1.5 mt-3 pt-2 border-t border-ss-border/40">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSymbol(item.symbol);
                    onNavigateToChain(item.symbol);
                  }}
                  className="text-[10px] py-0.5 px-1 justify-center border-ss-border hover:border-ss-brand"
                  title="Ver cadena de opciones de este ticker"
                >
                  Opciones
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSymbol(item.symbol);
                    onNavigateToAnalysis(item.symbol);
                  }}
                  className="text-[10px] py-0.5 px-1 justify-center border-ss-border hover:border-ss-brand text-ss-brand"
                  title="Simular Covered Call o Cash-Secured Put"
                >
                  Simular
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Selected Asset Interactive TradingView Chart (fuente independiente: no acredita los precios de las tarjetas) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums text-ss-subtle px-1">
          <span>GRÁFICO INTERACTIVO DE ACTIVO SELECCIONADO</span>
          <span className="text-ss-brand font-semibold">{previewSymbol}</span>
        </div>
        <p className="px-1 text-[11px] text-ss-muted">El gráfico es de TradingView, con su propia fuente; los precios de las tarjetas no provienen de él.</p>
        <TradingViewChart symbol={previewSymbol} defaultHeight={680} />
      </div>
    </div>
  );
};
