import React, { useEffect, useState } from 'react';
import type { Candle } from '@sixseven/contracts';
import { useApp } from '../../context/AppContext';
import { LightweightCandleChart } from './LightweightCandleChart';

const DAY_MS = 86_400_000;

/**
 * Gráfica nativa del simulador (reemplaza el iframe externo de TradingView). Carga las velas diarias reales de
 * options_api; si no están disponibles, avisa y el resto del simulador sigue funcionando.
 */
export const SimulatorChart: React.FC<{ symbol: string; height?: number }> = ({ symbol, height = 420 }) => {
  const { api } = useApp();
  const [state, setState] = useState<{ bars: Candle[]; source?: string; asOf?: string; error?: string; loading: boolean }>({ bars: [], loading: true });

  useEffect(() => {
    let alive = true;
    setState({ bars: [], loading: true });
    const start = new Date(Date.now() - 440 * DAY_MS).toISOString();
    api
      .getCandles(symbol, '1Day', { start, limit: 300 })
      .then((r) => alive && setState({ bars: r.bars, ...(r.source ? { source: r.source } : {}), ...(r.asOf ? { asOf: r.asOf } : {}), error: r.success ? undefined : r.error, loading: false }))
      .catch((e: unknown) => alive && setState({ bars: [], error: e instanceof Error ? e.message : 'Error de conexión', loading: false }));
    return () => { alive = false; };
  }, [api, symbol]);

  return (
    <section aria-label="Gráfica de velas" data-testid="simulator-chart" className="rounded-lg border border-ss-border bg-ss-panel p-3">
      <h3 className="mb-2 text-xs font-medium uppercase text-ss-muted">{symbol.toUpperCase()} · velas diarias</h3>
      {state.loading ? (
        <p className="text-xs text-ss-muted">Cargando velas…</p>
      ) : state.error || state.bars.length === 0 ? (
        <p role="status" className="text-xs text-ss-warning" data-testid="simulator-chart-unavailable">
          Velas no disponibles{state.error ? `: ${state.error}` : ''}. El simulador sigue funcionando sin la gráfica.
        </p>
      ) : (
        <LightweightCandleChart candles={state.bars} timeframe="1Day" height={height} source={state.source} asOf={state.asOf} />
      )}
    </section>
  );
};
