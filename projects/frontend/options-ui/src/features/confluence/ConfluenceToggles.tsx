import React, { useEffect, useMemo, useState } from 'react';
import type { CoreId, CoreResultDTO } from '@sixseven/contracts';
import { Badge } from '../../components/Badge';
import { computeConfluence } from './confluenceAdapter';
import { ConfigureCoreButton } from './CoreThresholdsDialog';
import type { CoreThresholdsState } from './CoreThresholdsContext';
import {
  CORE_IDS,
  CORE_LABELS,
  ConfluenceCoherenceError,
  MAX_CORE_WEIGHT,
  type ConfluenceExpectation,
  type ConfluenceSummary,
  type ConfluenceWeights,
} from './confluenceTypes';

export interface ConfluenceTogglesProps {
  results: readonly CoreResultDTO[];
  expected?: ConfluenceExpectation;
  /** Notifica cada recálculo en cliente (alternancia de cores o cambio de pesos). */
  onSummaryChange?: (summary: ConfluenceSummary | null) => void;
  /** Selección inicial (p. ej. la usada en el ranking del Modo 1): mismo significado en ambos modos. */
  initialEnabled?: readonly CoreId[];
  initialWeights?: ConfluenceWeights;
  /** Notifica los cores activados (para ocultar señales y marcadores de los desactivados). */
  onEnabledChange?: (enabled: ReadonlySet<CoreId>) => void;
  /** Notifica los pesos asignados a cada core tras cualquier edición. */
  onWeightsChange?: (weights: ConfluenceWeights) => void;
  /** Umbrales editables del modo ([UMB-ED-01]); sin él no se muestra «Configurar». */
  thresholds?: CoreThresholdsState;
  /** Cores que no pueden habilitarse ahora (p. ej. declaración incompleta); si están habilitados, se deshabilitan. */
  lockedIds?: readonly CoreId[];
  /** Aviso cuando se intenta habilitar un core bloqueado. */
  onBlockedEnable?: (id: CoreId) => void;
  /** Petición externa de habilitar o deshabilitar un core (cada `seq` nuevo se aplica una vez). */
  coreRequest?: { id: CoreId; on: boolean; seq: number } | null;
  /** Solo presentación: filas en cuadrícula con columnas fijas y encabezado reorganizado (Modo 2). Sin efecto en el cálculo. */
  aligned?: boolean;
}

const statusVariant = (status: string) =>
  status === 'PASS' ? 'gain' : status === 'FAIL' ? 'error' : status === 'UNAVAILABLE' ? 'neutral' : 'warning';

/** Interruptores y pesos por core con recálculo reactivo; la confluencia no es PoP. */
export const ConfluenceToggles: React.FC<ConfluenceTogglesProps> = ({
  results,
  expected,
  onSummaryChange,
  initialEnabled,
  initialWeights,
  onEnabledChange,
  onWeightsChange,
  thresholds,
  lockedIds,
  onBlockedEnable,
  coreRequest,
  aligned = false,
}) => {
  const [enabled, setEnabled] = useState<Set<CoreId>>(() => new Set(initialEnabled ?? CORE_IDS));
  const lockedKey = (lockedIds ?? []).join('|');
  useEffect(() => {
    if (!lockedIds?.length) return;
    setEnabled((prev) => (lockedIds.some((id) => prev.has(id)) ? new Set([...prev].filter((id) => !lockedIds.includes(id))) : prev));
  }, [lockedKey]);
  useEffect(() => {
    if (!coreRequest) return;
    setEnabled((prev) => {
      if (coreRequest.on === prev.has(coreRequest.id)) return prev;
      if (coreRequest.on && lockedIds?.includes(coreRequest.id)) return prev;
      const next = new Set(prev);
      if (coreRequest.on) next.add(coreRequest.id); else next.delete(coreRequest.id);
      return next;
    });
  }, [coreRequest?.seq]);
  const [weights, setWeights] = useState<ConfluenceWeights>(() => ({ ...(initialWeights ?? {}) }));

  useEffect(() => {
    onEnabledChange?.(enabled);
  }, [enabled, onEnabledChange]);

  useEffect(() => {
    onWeightsChange?.(weights);
  }, [weights, onWeightsChange]);

  // Dependencias primitivas: un objeto `expected` nuevo en cada render no debe forzar recálculos ni bucles.
  const expSymbol = expected?.symbol;
  const expStrategy = expected?.strategy;
  const expAsOf = expected?.asOf;
  const computed = useMemo(() => {
    try {
      const exp = expSymbol !== undefined && expStrategy !== undefined ? { symbol: expSymbol, strategy: expStrategy, ...(expAsOf !== undefined ? { asOf: expAsOf } : {}) } : undefined;
      return { summary: computeConfluence(results, enabled, weights, exp), error: null as string | null };
    } catch (e) {
      if (e instanceof ConfluenceCoherenceError) return { summary: null, error: e.message };
      throw e;
    }
  }, [results, enabled, weights, expSymbol, expStrategy, expAsOf]);

  useEffect(() => {
    onSummaryChange?.(computed.summary);
  }, [computed.summary, onSummaryChange]);

  const toggle = (id: CoreId) => {
    if (!enabled.has(id) && lockedIds?.includes(id)) { onBlockedEnable?.(id); return; }
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const setWeight = (id: CoreId, raw: string) => {
    const value = Number(raw);
    setWeights((prev) => ({ ...prev, [id]: Number.isFinite(value) ? Math.min(MAX_CORE_WEIGHT, Math.max(0, value)) : 1 }));
  };

  const summary = computed.summary;
  const badges = <>
    {results.length > 0 && summary?.state === 'NO_EVALUABLE' && <span data-testid="badge-no-evaluable"><Badge variant="neutral">NO EVALUABLE</Badge></span>}
    {results.length > 0 && summary?.state === 'EVALUABLE' && summary.incomplete && <Badge variant="warning">Datos incompletos</Badge>}
  </>;
  const pctText = summary?.confluencePct === null ? 'N/A' : `${summary?.confluencePct.toFixed(1)}%`;
  return (
    <section aria-label="Confluencia de cores" className="rounded-lg border border-ss-border bg-ss-panel p-4 space-y-3" data-testid="confluence-panel">
      {aligned ? (
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-ss-text">Confluencia</h3>
              {badges}
            </div>
            {summary && results.length > 0 && <p className="text-xs text-ss-muted" data-testid="confluence-label">{summary.label}</p>}
            {results.length === 0 && (
              <p className="text-xs text-ss-muted tabular-nums" data-testid="confluence-pending">
                Selecciona los cores deseados y presiona «Evaluar».
              </p>
            )}
            <p className="text-[11px] text-ss-subtle">
              La confluencia es la media ponderada de scores de cores; no es la probabilidad de beneficio (PoP).
            </p>
          </div>
          {summary && results.length > 0 && (
            <div className="text-4xl font-bold leading-none tabular-nums text-ss-text" data-testid="confluence-pct">{pctText}</div>
          )}
        </header>
      ) : (
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ss-text">Confluencia</h3>
        {badges}
      </header>
      )}

      {enabled.size === 0 && (
        <p role="status" className="text-xs text-ss-warning tabular-nums" data-testid="zero-cores-notice">
          Elige al menos un análisis para evaluar confluencia.
        </p>
      )}

      {computed.error && (
        <p role="alert" className="text-xs text-ss-error tabular-nums">Resultados incoherentes: {computed.error}</p>
      )}

      {!aligned && summary && results.length > 0 && (
        <div>
          <div className="text-3xl font-bold tabular-nums text-ss-text" data-testid="confluence-pct">
            {pctText}
          </div>
          <p className="text-xs text-ss-muted" data-testid="confluence-label">{summary.label}</p>
        </div>
      )}
      {!aligned && results.length === 0 && (
        <p className="text-xs text-ss-muted tabular-nums" data-testid="confluence-pending">
          Selecciona los cores deseados y presiona «Evaluar».
        </p>
      )}
      {!aligned && <p className="text-[11px] text-ss-subtle">
        La confluencia es la media ponderada de scores de cores; no es la probabilidad de beneficio (PoP).
      </p>}

      {aligned && <div aria-hidden className="hidden grid-cols-[minmax(7.5rem,1fr)_6.25rem_5.5rem_3.5rem] gap-x-2 text-[10px] uppercase tracking-wide text-ss-subtle sm:grid">
        <span /><span /><span /><span className="text-center">Peso</span>
      </div>}
      <ul className="divide-y divide-ss-border">
        {CORE_IDS.map((id) => {
          const result = results.find((r) => r.coreId === id);
          const row = summary?.rows.find((r) => r.coreId === id);
          const statusBadge = !enabled.has(id)
            ? <span data-testid={`disabled-${id}`}><Badge size="sm" variant="outline">desactivado</Badge></span>
            : result ? <Badge size="sm" variant={statusVariant(result.status)}>{result.status}</Badge> : <Badge size="sm" variant="outline">sin resultado</Badge>;
          const weightInput = (
            <input
              type="number"
              min={0}
              max={MAX_CORE_WEIGHT}
              step={0.5}
              value={weights[id] ?? 1}
              onChange={(e) => setWeight(id, e.target.value)}
              aria-label={`Peso ${CORE_LABELS[id]}`}
              className={`${aligned ? 'w-14 text-center' : 'w-16'} rounded border border-ss-border bg-ss-bg px-1 py-0.5 tabular-nums`}
            />
          );
          if (aligned) {
            return (
              <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 py-2.5 text-xs sm:grid-cols-[minmax(7.5rem,1fr)_6.25rem_5.5rem_3.5rem]" data-testid={`row-${id}`}>
                <label className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
                  <input type="checkbox" checked={enabled.has(id)} onChange={() => toggle(id)} aria-label={`Activar ${CORE_LABELS[id]}`} />
                  <span className="min-w-0 text-ss-text [overflow-wrap:anywhere]">{CORE_LABELS[id]}</span>
                </label>
                <div className="flex min-w-0 items-center sm:justify-center">{statusBadge}</div>
                <div className="flex items-center justify-end gap-3 sm:contents">
                  <div className="flex flex-wrap items-center gap-1 sm:justify-center"><ConfigureCoreButton coreId={id} thresholds={thresholds} compact /></div>
                  <label className="flex items-center justify-end gap-1">
                    <span className="text-ss-muted sm:sr-only">Peso</span>
                    {weightInput}
                  </label>
                </div>
                {row?.neutralized && (
                  <span className="col-span-full pl-6 text-ss-warning tabular-nums" data-testid={`neutralized-${id}`}>peso efectivo 0 (sin datos suficientes)</span>
                )}
              </li>
            );
          }
          return (
            <li key={id} className="flex flex-wrap items-center gap-3 py-2 text-xs" data-testid={`row-${id}`}>
              <label className="flex w-[14rem] shrink-0 items-center gap-2">
                <input type="checkbox" checked={enabled.has(id)} onChange={() => toggle(id)} aria-label={`Activar ${CORE_LABELS[id]}`} />
                <span className="text-ss-text">{CORE_LABELS[id]}</span>
              </label>
              <span className="inline-flex w-[5.5rem] shrink-0 items-center gap-1"><ConfigureCoreButton coreId={id} thresholds={thresholds} /></span>
              {statusBadge}
              <label className="flex items-center gap-1 ml-auto">
                <span className="text-ss-muted">Peso</span>
                {weightInput}
              </label>
              {row?.neutralized && (
                <span className="text-ss-warning tabular-nums" data-testid={`neutralized-${id}`}>peso efectivo 0 (sin datos suficientes)</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
