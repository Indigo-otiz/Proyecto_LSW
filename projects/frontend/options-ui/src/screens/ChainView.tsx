import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { TradingViewChart } from '../components/TradingViewChart';
import type { ChainCoverage, ChainStrikeRow, MarketFailure, OptionQuote } from '../types';
import { expirationOptions } from './chainExpirations';
import { IconAlert } from '../components/icons';

export interface ChainViewProps {
  onSelectOptionForSimulation?: (option: OptionQuote, spotPrice: number) => void;
  onSelectOptionForEvaluation?: (option: OptionQuote, spotPrice: number) => void;
  onSelectOptionForOrder?: (option: OptionQuote, spotPrice: number) => void;
}

const POPULAR_TICKERS = ['AAPL', 'TSLA', 'NVDA', 'MSFT', 'SPY', 'QQQ', 'AMZN', 'GOOGL', 'AMD'];

// R2 (v2-cadena-integridad-cotizacion): estados de spot y cadena separados y ligados a su contexto de consulta.
type SpotData = { price: number; source: string; provider?: string; observedAt: string; capturedAt?: string; priceBasis?: string; feed?: string };
type SpotState = { key: string } & ({ status: 'loading' } | { status: 'ok'; data: SpotData } | { status: 'error'; message: string; failure: MarketFailure });
type ChainState = { key: string } & (
  | { status: 'loading' }
  | { status: 'ok'; rows: ChainStrikeRow[]; source: string; provider?: string; coverage?: ChainCoverage; unpaired: number; rejected: number }
  | { status: 'error'; message: string; failure: MarketFailure });
type CalendarOrigin = 'PUBLISHED' | 'OBSERVED';

const failureOf = (r: MarketFailure): MarketFailure => ({
  ...(r.reasonCode ? { reasonCode: r.reasonCode } : {}), ...(r.provider ? { provider: r.provider } : {}),
  ...(r.retryAt ? { retryAt: r.retryAt } : {}), ...(r.localRejection ? { localRejection: r.localRejection } : {}),
});
/** Motivo y reanudación tal como llegaron; un rechazo local se nombra como tal (no es un código del servidor). */
const failureNote = (f: MarketFailure) => [
  f.reasonCode ? ` Motivo del servidor: ${f.reasonCode}${f.provider ? ` (${f.provider})` : ''}.` : '',
  f.retryAt ? ` Disponible de nuevo a partir de ${f.retryAt}.` : '',
].join('');
const age = (iso: string) => {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  return min < 1 ? ' (hace menos de 1 min)' : min < 60 ? ` (hace ${min} min)` : min < 1440 ? ` (hace ${Math.floor(min / 60)} h)` : ` (hace ${Math.floor(min / 1440)} d)`;
};
const spotProvenance = (d: SpotData, requested: string) =>
  `${d.source} · ${d.provider ? `proveedor ${d.provider}` : `proveedor no informado (pedido ${requested})`} · observado ${d.observedAt}${age(d.observedAt)}`;
const chainProvenance = (c: { source: string; provider?: string; coverage?: ChainCoverage }, requested: string) =>
  `${c.source} · ${c.provider ? `proveedor ${c.provider}` : `proveedor no informado (pedido ${requested})`} · cobertura ${c.coverage?.status ?? 'no informada'}`;
const coverageNote = (c?: ChainCoverage) =>
  !c ? ' Cobertura no informada.' : c.status === 'COMPLETE' ? '' : ` Cobertura ${c.status === 'INCOMPLETE' ? 'incompleta' : 'desconocida'}${c.reason ? ` (${c.reason})` : ''}.`;

export const ChainView: React.FC<ChainViewProps> = ({
  onSelectOptionForSimulation,
  onSelectOptionForEvaluation,
  onSelectOptionForOrder,
}) => {
  const { selectedSymbol, setSelectedSymbol, chainProvider, setChainProvider, api, datastore } = useApp();
  const [tickerInput, setTickerInput] = useState<string>(selectedSymbol || 'AAPL');
  const [filterMode, setFilterMode] = useState<'ALL' | 'CALLS' | 'PUTS'>('ALL');
  const [showChart, setShowChart] = useState<boolean>(false);

  // R2 · CHAIN-I01: todo dato queda ligado al contexto que lo pidió. El vencimiento elegido pertenece a la base
  // (símbolo, proveedor, almacén): al cambiarla vuelve a «más cercano» sin una consulta intermedia con la fecha anterior.
  const baseKey = `${selectedSymbol}|${chainProvider}|${datastore}`;
  const [expChoice, setExpChoice] = useState<{ base: string; exp?: string }>({ base: baseKey });
  const selectedExp = expChoice.base === baseKey ? expChoice.exp : undefined;
  const contextKey = `${baseKey}|${selectedExp ?? ''}`;
  const [spot, setSpot] = useState<SpotState | null>(null);
  const [chain, setChain] = useState<ChainState | null>(null);
  const [calendar, setCalendar] = useState<{ base: string; dates: string[]; origin: CalendarOrigin } | null>(null);
  const generation = useRef(0);

  // Lo que no es del contexto vigente no se presenta ni habilita acciones, ni siquiera en el primer render tras el cambio.
  const spotNow = spot?.key === contextKey ? spot : null;
  const chainNow = chain?.key === contextKey ? chain : null;
  const calendarNow = calendar?.base === baseKey ? calendar : null;
  const verifiedSpot = spotNow?.status === 'ok' ? spotNow.data.price : null;
  const chainRows = chainNow?.status === 'ok' ? chainNow.rows : [];
  const actionsReady = verifiedSpot !== null && chainNow?.status === 'ok';

  const handleEvaluate = (opt: OptionQuote) => {
    if (!actionsReady || verifiedSpot === null) return; // CHAIN-I04: nunca un spot ausente, cero o de otra consulta
    if (onSelectOptionForEvaluation) {
      onSelectOptionForEvaluation(opt, verifiedSpot);
    } else if (onSelectOptionForSimulation) {
      onSelectOptionForSimulation(opt, verifiedSpot);
    }
  };

  const handleOrder = (opt: OptionQuote) => {
    if (!actionsReady || verifiedSpot === null) return;
    if (onSelectOptionForOrder) {
      onSelectOptionForOrder(opt, verifiedSpot);
    } else if (onSelectOptionForSimulation) {
      onSelectOptionForSimulation(opt, verifiedSpot);
    }
  };

  // Sync internal input if global selectedSymbol changes
  useEffect(() => {
    setTickerInput(selectedSymbol);
  }, [selectedSymbol]);

  // Spot y cadena se piden por separado (CHAIN-I02); cada respuesta solo se aplica si su generación sigue vigente.
  useEffect(() => {
    const gen = ++generation.current;
    const key = contextKey;
    const live = () => generation.current === gen;
    setSpot({ key, status: 'loading' });
    setChain({ key, status: 'loading' });

    void api.getSpotQuote(selectedSymbol, chainProvider).then((res) => {
      if (!live()) return;
      if (res.success && res.data) {
        setSpot({ key, status: 'ok', data: {
          price: res.data.spotPriceUSD, source: res.data.source, provider: res.data.provider, observedAt: res.data.observedAt ?? res.data.timestamp,
          capturedAt: res.data.capturedAt, priceBasis: res.data.priceBasis, feed: res.data.feed,
        } });
      } else {
        setSpot({ key, status: 'error', message: res.error ?? 'Cotización no disponible', failure: failureOf(res) });
      }
    }, (err: unknown) => { if (live()) setSpot({ key, status: 'error', message: err instanceof Error ? err.message : 'Error de conexión', failure: {} }); });

    void api.getChainData(selectedSymbol, undefined, chainProvider, selectedExp).then((res) => {
      if (!live()) return;
      if (!res.success) {
        setChain({ key, status: 'error', message: res.error ?? `El proveedor ${chainProvider} no devolvió contratos para ${selectedSymbol}`, failure: failureOf(res) });
        return;
      }
      setChain({ key, status: 'ok', rows: res.rows, source: res.source, provider: res.provider, coverage: res.coverage,
        unpaired: res.unpaired?.length ?? 0, rejected: res.rejectedContracts ?? 0 });
      // CHAIN-I03: solo fechas publicadas u observadas en esta cadena; nunca el calendario educativo como negociable.
      const published = res.expirationsSource !== 'EDUCATIONAL_MODEL' && res.expirations?.length ? res.expirations : null;
      const observed = [...new Set(res.rows.flatMap((r) => [r.call.expiration, r.put.expiration]))].sort();
      const dates = published ?? observed;
      if (!selectedExp || published) setCalendar({ base: baseKey, dates, origin: published ? (res.expirationsSource === 'OBSERVED_IN_CHAIN' ? 'OBSERVED' : 'PUBLISHED') : 'OBSERVED' });
    }, (err: unknown) => { if (live()) setChain({ key, status: 'error', message: err instanceof Error ? err.message : 'Error de conexión', failure: {} }); });

    return () => { if (generation.current === gen) generation.current++; }; // al desmontar o cambiar de contexto
  }, [contextKey]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tickerInput.trim().toUpperCase();
    if (clean && clean !== selectedSymbol) {
      setSelectedSymbol(clean);
    }
  };

  // Vencimientos de la cadena vigente, con DTE real a hoy. La fecha elegida se mantiene visible aunque ya no se publique.
  const expirations = expirationOptions(calendarNow?.dates ?? []);
  const selectedMissing = !!selectedExp && !!calendarNow && !calendarNow.dates.includes(selectedExp);
  const spotLoading = !spotNow || spotNow.status === 'loading';
  const chainLoading = !chainNow || chainNow.status === 'loading';

  return (
    <div className="space-y-6">
      {/* Top Banner: Symbol & Spot Price & Provider */}
      <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            {/* Searchable Ticker Input */}
            <div>
              <span className="text-[10px] tabular-nums text-ss-subtle uppercase">Activo Subyacente (Cualquier Ticker)</span>
              <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 mt-0.5">
                <input
                  type="text"
                  value={tickerInput}
                  onChange={(e) => setTickerInput(e.target.value.toUpperCase())}
                  placeholder="ej. SPY, TSLA"
                  className="bg-ss-bg border border-ss-border text-base font-bold tabular-nums text-ss-text rounded px-3 py-1 w-32 focus:outline-none focus:border-ss-brand"
                />
                <Button type="submit" variant="outline" size="sm" className="text-xs">
                  Buscar
                </Button>
              </form>
            </div>

            {/* Precio spot (FMQ-01…04): solo un precio verificable del contexto vigente; si no, «No disponible». */}
            <div className="border-l border-ss-border/60 pl-4" data-testid="chain-spot">
              <span className="text-[10px] tabular-nums text-ss-subtle uppercase">Precio spot</span>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="text-xl font-bold tabular-nums text-ss-text" data-testid="chain-spot-price">
                  {spotLoading ? 'Consultando…' : spotNow?.status === 'ok' ? `$${spotNow.data.price.toFixed(2)}` : 'No disponible'}
                </span>
                <span className="text-xs tabular-nums text-ss-muted" data-testid="chain-spot-change">Variación diaria: no disponible</span>
              </div>
            </div>

            {/* Provider Switcher with Strict D05 */}
            <div className="border-l border-ss-border/60 pl-4">
              <span className="text-[10px] tabular-nums text-ss-subtle uppercase">Proveedor de Cadena</span>
              <div className="mt-0.5">
                <select
                  value={chainProvider}
                  onChange={(e) => setChainProvider(e.target.value as any)}
                  className="bg-ss-bg border border-ss-border text-xs tabular-nums text-ss-text rounded px-2 py-1 focus:outline-none focus:border-ss-brand"
                  title="Fuente activa de datos de opciones (Sin fallback silencioso)"
                >
                  <option value="ALPACA">Alpaca Market Data (SIP / Extended Hours)</option>
                  <option value="YAHOO_FINANCE">Yahoo Finance (Público en vivo)</option>
                  <option value="WEBULL">Webull OpenAPI (Sandbox api.sandbox.webull.com)</option>
                </select>
              </div>
            </div>

            {/* Selector de vencimiento (dinámico) */}
            <div className="border-l border-ss-border/60 pl-4">
              <span className="text-[10px] tabular-nums text-ss-subtle uppercase">Vencimiento</span>
              <div className="mt-0.5">
                <select
                  aria-label="Vencimiento"
                  value={selectedExp ?? ''}
                  onChange={(e) => setExpChoice({ base: baseKey, exp: e.target.value || undefined })}
                  className="bg-ss-bg border border-ss-border text-xs tabular-nums text-ss-text rounded px-2 py-1 focus:outline-none focus:border-ss-brand"
                >
                  <option value="">Más cercano disponible</option>
                  {expirations.map((e) => (
                    <option key={e.date} value={e.date}>{e.date} ({e.dte} DTE)</option>
                  ))}
                  {selectedMissing && <option value={selectedExp}>{selectedExp} (no publicado en esta consulta)</option>}
                </select>
              </div>
            </div>

            {/* Procedencia separada de spot y cadena (FMQ-02, CHAIN-I02) */}
            <div className="border-l border-ss-border/60 pl-4 hidden md:block" data-testid="chain-provenance">
              <span className="text-[10px] tabular-nums text-ss-subtle uppercase">Procedencia</span>
              <dl className="mt-1 space-y-0.5 text-[11px] tabular-nums text-ss-muted">
                <div className="flex gap-1"><dt>Spot:</dt><dd className="text-ss-text">{spotNow?.status === 'ok' ? spotProvenance(spotNow.data, chainProvider) : spotLoading ? 'consultando' : 'no disponible'}</dd></div>
                <div className="flex gap-1"><dt>Cadena:</dt><dd className="text-ss-text">{chainNow?.status === 'ok' ? chainProvenance(chainNow, chainProvider) : chainLoading ? 'consultando' : 'no disponible'}</dd></div>
              </dl>
              {chainNow?.status === 'ok' && chainNow.source.includes('EXTENDED') && (
                <span className="mt-1 inline-block text-[10px] tabular-nums text-ss-text bg-ss-brand/10 px-1.5 py-0.5 rounded border border-ss-brand/30">
                  Pre/Post Mercado
                </span>
              )}
            </div>
          </div>

          {/* Filter view pills */}
          <div className="flex items-center gap-1 border border-ss-border rounded bg-ss-bg p-0.5 text-xs tabular-nums">
            <button
              onClick={() => setFilterMode('ALL')}
              className={`px-2.5 py-1 rounded ${filterMode === 'ALL' ? 'bg-ss-raised text-ss-text font-semibold' : 'text-ss-subtle'}`}
            >
              Cadena Completa
            </button>
            <button
              onClick={() => setFilterMode('PUTS')}
              className={`px-2.5 py-1 rounded ${filterMode === 'PUTS' ? 'bg-ss-put/20 text-ss-put font-semibold' : 'text-ss-subtle'}`}
            >
              Puts (CSP)
            </button>
            <button
              onClick={() => setFilterMode('CALLS')}
              className={`px-2.5 py-1 rounded ${filterMode === 'CALLS' ? 'bg-ss-call/20 text-ss-call font-semibold' : 'text-ss-subtle'}`}
            >
              Calls (CC)
            </button>
          </div>
        </div>

        {/* Quick Ticker Shortcuts */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-ss-border/40 text-xs tabular-nums">
          <span className="text-ss-subtle text-[11px]">Símbolos Rápidos:</span>
          {POPULAR_TICKERS.map((sym) => (
            <button
              key={sym}
              onClick={() => {
                setSelectedSymbol(sym);
                setTickerInput(sym);
              }}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                selectedSymbol === sym
                  ? 'bg-ss-brand text-ss-onBrand font-bold'
                  : 'bg-ss-bg text-ss-muted hover:text-ss-text hover:bg-ss-raised border border-ss-border'
              }`}
            >
              {sym}
            </button>
          ))}

          <div className="ml-auto">
            <button
              onClick={() => setShowChart((prev) => !prev)}
              className={`px-3 py-1 rounded text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                showChart
                  ? 'bg-ss-brand/20 text-ss-brand border border-ss-brand/40'
                  : 'bg-ss-bg text-ss-muted hover:text-ss-text border border-ss-border'
              }`}
            >
              <span>{showChart ? 'Ocultar Gráfico' : 'Gráfico TradingView'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Optional TradingView Interactive Chart */}
      {showChart && (
        <TradingViewChart symbol={selectedSymbol} defaultHeight={680} />
      )}

      {/* Cotización spot no disponible: independiente de la cadena (CHAIN-I02) */}
      {spotNow?.status === 'error' && (
        <div role="status" data-testid="chain-spot-unavailable" className="bg-ss-warning/10 border border-ss-warning/40 rounded-lg p-3 text-xs text-ss-text space-y-1">
          <p className="font-semibold">Precio spot no disponible para {selectedSymbol}</p>
          <p className="text-ss-muted">{spotNow.message}{failureNote(spotNow.failure)}</p>
          <p className="text-ss-muted">Puedes consultar los contratos, pero Evaluar y Operar necesitan un precio spot verificable.</p>
        </div>
      )}

      {/* Falla de la cadena del proveedor activo, sin fallback silencioso */}
      {chainNow?.status === 'error' && (
        <div role="alert" className="bg-ss-error/10 border-2 border-ss-error/40 rounded-lg p-4 text-xs tabular-nums text-ss-error space-y-2">
          <div className="flex flex-wrap items-center gap-2 font-bold uppercase tracking-wider">
            <IconAlert className="h-3.5 w-3.5" />
            <span>Cadena de opciones no disponible</span>
            <span className="text-[10px] px-2 py-0.5 rounded bg-ss-error/20 border border-ss-error/40">SIN FALLBACK SILENCIOSO</span>
          </div>
          <p className="text-ss-text">{chainNow.message}{failureNote(chainNow.failure)}</p>
          <p className="text-[11px] text-ss-muted">
            La plataforma no oculta fallos ni simula cotizaciones ficticias cuando falla un proveedor.
            Puedes cambiar de proveedor desde el selector superior o configurar las credenciales en <strong>Conexiones</strong>.
          </p>
        </div>
      )}

      {/* Options Chain Table (con la cadena en error solo queda el aviso de arriba) */}
      {chainNow?.status !== 'error' && <div className="bg-ss-panel border border-ss-border rounded-lg overflow-hidden">
        {chainLoading ? (
          <div className="p-12 text-center text-ss-muted tabular-nums text-sm space-y-2">
            <div className="inline-block animate-spin w-5 h-5 border-2 border-ss-brand border-t-transparent rounded-full" />
            <p>Consultando la cadena de opciones de {chainProvider} para {selectedSymbol}...</p>
          </div>
        ) : chainNow?.status === 'ok' && chainRows.length === 0 ? (
          <div className="p-12 text-center text-ss-muted tabular-nums text-sm" data-testid="chain-empty">
            El proveedor no devolvió contratos para {selectedSymbol}{selectedExp ? ` con vencimiento ${selectedExp}` : ''}.{coverageNote(chainNow.coverage)}
          </div>
        ) : chainRows.length > 0 ? (
          <div className="overflow-x-auto">
            {chainNow?.status === 'ok' && (chainNow.rejected > 0 || chainNow.unpaired > 0 || chainNow.coverage?.status !== 'COMPLETE') && (
              <p className="px-3 py-2 text-[11px] text-ss-muted border-b border-ss-border/60" data-testid="chain-partial">
                {chainNow.rejected > 0 ? `${chainNow.rejected} contratos recibidos se descartaron por datos inválidos o de otro contexto. ` : ''}
                {chainNow.unpaired > 0 ? `${chainNow.unpaired} contratos sin pata opuesta no se muestran. ` : ''}
                {coverageNote(chainNow.coverage).trim()}
              </p>
            )}
            {!actionsReady && (
              <p id="chain-actions-note" className="px-3 py-2 text-[11px] text-ss-text bg-ss-warning/10 border-b border-ss-border/60" data-testid="chain-actions-blocked">
                Evaluar y Operar están desactivados: se necesita un precio spot verificable de {selectedSymbol} para esta consulta.
              </p>
            )}
            <table className="w-full text-xs tabular-nums border-collapse">
              <thead>
                <tr className="border-b border-ss-border bg-ss-raised/60 text-ss-subtle text-[11px]">
                  {/* Calls header */}
                  {filterMode !== 'PUTS' ? (
                    <>
                      <th className="py-2.5 px-3 text-left text-ss-call">CALL BID</th>
                      <th className="py-2.5 px-3 text-left text-ss-call">CALL ASK</th>
                      <th className="py-2.5 px-3 text-left text-ss-call">MID</th>
                      <th className="py-2.5 px-3 text-left text-ss-call">IV</th>
                      <th className="py-2.5 px-3 text-left text-ss-call">DELTA</th>
                      <th className="py-2.5 px-3 text-center text-ss-call">ACCIÓN CC</th>
                    </>
                  ) : null}

                  {/* Strike header */}
                  <th className="py-2.5 px-4 text-center bg-ss-bg text-ss-text font-bold border-x border-ss-border">
                    STRIKE
                  </th>

                  {/* Puts header */}
                  {filterMode !== 'CALLS' ? (
                    <>
                      <th className="py-2.5 px-3 text-center text-ss-put">ACCIÓN CSP</th>
                      <th className="py-2.5 px-3 text-right text-ss-put">DELTA</th>
                      <th className="py-2.5 px-3 text-right text-ss-put">IV</th>
                      <th className="py-2.5 px-3 text-right text-ss-put">MID</th>
                      <th className="py-2.5 px-3 text-right text-ss-put">PUT BID</th>
                      <th className="py-2.5 px-3 text-right text-ss-put">PUT ASK</th>
                    </>
                  ) : null}
                </tr>
              </thead>

              <tbody className="divide-y divide-ss-border/40">
                {chainRows.map((row) => {
                  const isAtm = verifiedSpot !== null && Math.abs(verifiedSpot - row.strike) < (verifiedSpot * 0.02); // sin spot no hay ATM
                  return (
                    <tr
                      key={row.strike}
                      className={`hover:bg-ss-raised/40 transition-colors ${
                        isAtm ? 'bg-ss-brand/5 font-semibold' : ''
                      }`}
                    >
                      {/* Calls data */}
                      {filterMode !== 'PUTS' ? (
                        <>
                          <td className="py-2 px-3 text-left text-ss-muted">${row.call.bid.toFixed(2)}</td>
                          <td className="py-2 px-3 text-left text-ss-muted">${row.call.ask.toFixed(2)}</td>
                          <td className="py-2 px-3 text-left text-ss-call font-semibold">${row.call.mid.toFixed(2)}</td>
                          <td className="py-2 px-3 text-left text-ss-subtle">{row.call.iv === null ? '—' : `${(row.call.iv * 100).toFixed(1)}%`}</td>
                          <td className="py-2 px-3 text-left text-ss-subtle">{row.call.delta === null ? '—' : row.call.delta.toFixed(2)}</td>
                          <td className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleEvaluate(row.call)}
                                disabled={!actionsReady}
                                aria-describedby={actionsReady ? undefined : 'chain-actions-note'}
                                className="border-ss-border text-ss-muted hover:text-ss-text hover:bg-ss-raised py-0.5 px-2 text-[10px]"
                                title="Evaluar contrato en Modo 2 con los 7 cores"
                              >
                                Evaluar
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleOrder(row.call)}
                                disabled={!actionsReady}
                                aria-describedby={actionsReady ? undefined : 'chain-actions-note'}
                                className="border-ss-call/40 text-ss-call hover:bg-ss-call/10 py-0.5 px-2 text-[10px] font-semibold"
                                title="Poner orden en la Mesa de Órdenes"
                              >
                                Operar CC
                              </Button>
                            </div>
                          </td>
                        </>
                      ) : null}

                      {/* Centered Strike column */}
                      <td className="py-2 px-4 text-center bg-ss-bg text-ss-text font-bold text-sm border-x border-ss-border">
                        <div className="flex items-center justify-center gap-1.5">
                          <span>${row.strike.toFixed(2)}</span>
                          {isAtm ? <Badge variant="brand" size="sm">ATM</Badge> : null}
                        </div>
                      </td>

                      {/* Puts data */}
                      {filterMode !== 'CALLS' ? (
                        <>
                          <td className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleOrder(row.put)}
                                disabled={!actionsReady}
                                aria-describedby={actionsReady ? undefined : 'chain-actions-note'}
                                className="border-ss-put/40 text-ss-put hover:bg-ss-put/10 py-0.5 px-2 text-[10px] font-semibold"
                                title="Poner orden en la Mesa de Órdenes"
                              >
                                Operar CSP
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => handleEvaluate(row.put)}
                                disabled={!actionsReady}
                                aria-describedby={actionsReady ? undefined : 'chain-actions-note'}
                                className="border-ss-border text-ss-muted hover:text-ss-text hover:bg-ss-raised py-0.5 px-2 text-[10px]"
                                title="Evaluar contrato en Modo 2 con los 7 cores"
                              >
                                Evaluar
                              </Button>
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right text-ss-subtle">{row.put.delta === null ? '—' : row.put.delta.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right text-ss-subtle">{row.put.iv === null ? '—' : `${(row.put.iv * 100).toFixed(1)}%`}</td>
                          <td className="py-2 px-3 text-right text-ss-put font-semibold">${row.put.mid.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right text-ss-muted">${row.put.bid.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right text-ss-muted">${row.put.ask.toFixed(2)}</td>
                        </>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>}
    </div>
  );
};
