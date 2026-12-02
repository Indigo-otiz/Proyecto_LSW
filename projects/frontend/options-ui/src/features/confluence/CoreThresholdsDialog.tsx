import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { CORE_LABELS } from './confluenceTypes';
import {
  CONFIGURABLE_CORES, DEFAULT_CORE_THRESHOLDS, THRESHOLD_KEYS, changedThresholds, validateThresholds,
  type ConfigurableCoreId, type ThresholdIssue,
} from './coreThresholds';
import type { CoreThresholdsState } from './CoreThresholdsContext';

interface FieldSpec { label: string; step: number; unit?: string }
interface GroupSpec { title: string; keys: readonly string[] }

/** Etiquetas y agrupación de los campos editables ([UMB-ED-02], design D8). */
const FIELDS: Readonly<Record<string, FieldSpec>> = {
  maxDebtToEquity: { label: 'Deuda/capital máxima', step: 0.1, unit: '×' },
  ccMaxDebtToEquity: { label: 'Deuda/capital máxima con excepción en Covered Call', step: 0.1, unit: '×' },
  ccMinOperatingMargin: { label: 'Margen operativo mínimo para la excepción en Covered Call', step: 0.01, unit: 'fracción' },
  minCurrentRatio: { label: 'Current ratio mínimo (zona sana)', step: 0.05 },
  minQuickRatio: { label: 'Quick ratio mínimo (zona sana)', step: 0.05 },
  vetoCurrentRatio: { label: 'Current ratio de veto', step: 0.05 },
  vetoQuickRatio: { label: 'Quick ratio de veto', step: 0.05 },
  ccLiquidityMinOperatingMargin: { label: 'Margen operativo mínimo para liquidez en Covered Call', step: 0.01, unit: 'fracción' },
  maxPcrCsp: { label: 'Put/Call ratio máximo (Cash-Secured Put)', step: 0.05 },
  unusualVolumeThreshold: { label: 'Volumen inusual (veces la media de 20 días)', step: 0.1, unit: '×' },
  minCallOiConcentrationFraction: { label: 'Concentración mínima de interés abierto Call', step: 0.05, unit: 'fracción' },
  minOiCoverageFraction: { label: 'Cobertura mínima de interés abierto', step: 0.05, unit: 'fracción' },
  minVolumeCoverageFraction: { label: 'Cobertura mínima de volumen', step: 0.05, unit: 'fracción' },
  minVolumeHistoryCoverageFraction: { label: 'Cobertura mínima del historial de volumen del contrato', step: 0.05, unit: 'fracción' },
  rsiPeriod: { label: 'Periodo RSI', step: 1, unit: 'velas' },
  rsiLower: { label: 'Nivel inferior RSI', step: 1 },
  rsiUpper: { label: 'Nivel superior RSI', step: 1 },
  macdFast: { label: 'MACD media rápida', step: 1, unit: 'velas' },
  macdSlow: { label: 'MACD media lenta', step: 1, unit: 'velas' },
  macdSignal: { label: 'MACD señal', step: 1, unit: 'velas' },
  emaShort: { label: 'EMA corta', step: 1, unit: 'velas' },
  emaMedium: { label: 'EMA media', step: 1, unit: 'velas' },
  emaLong: { label: 'EMA larga', step: 1, unit: 'velas' },
  adxPeriod: { label: 'Periodo ADX', step: 1, unit: 'velas' },
  adxFavorableMin: { label: 'ADX favorable mínimo', step: 1 },
  adxFavorableMax: { label: 'ADX favorable máximo', step: 1 },
  adxUnfavorable: { label: 'ADX desfavorable (mayor que)', step: 1 },
  bollingerPeriod: { label: 'Periodo de Bollinger', step: 1, unit: 'velas' },
  bollingerMultiplier: { label: 'Multiplicador de Bollinger', step: 0.1, unit: 'σ' },
  passScore: { label: 'Puntuación mínima para PASS', step: 0.05 },
};

const GROUPS: Readonly<Record<ConfigurableCoreId, readonly GroupSpec[]>> = {
  FUNDAMENTAL: [
    { title: 'Apalancamiento y márgenes', keys: ['maxDebtToEquity', 'ccMaxDebtToEquity', 'ccMinOperatingMargin', 'ccLiquidityMinOperatingMargin'] },
    { title: 'Liquidez', keys: ['minCurrentRatio', 'minQuickRatio', 'vetoCurrentRatio', 'vetoQuickRatio'] },
  ],
  INSTITUCIONAL: [
    { title: 'Put/Call ratio y volumen', keys: ['maxPcrCsp', 'unusualVolumeThreshold', 'minCallOiConcentrationFraction'] },
    { title: 'Cobertura de la cadena', keys: ['minOiCoverageFraction', 'minVolumeCoverageFraction'] },
    { title: 'Historial del contrato', keys: ['minVolumeHistoryCoverageFraction'] },
  ],
  INDICADORES: [
    { title: 'RSI', keys: ['rsiPeriod', 'rsiLower', 'rsiUpper'] },
    { title: 'MACD', keys: ['macdFast', 'macdSlow', 'macdSignal'] },
    { title: 'Medias exponenciales', keys: ['emaShort', 'emaMedium', 'emaLong'] },
    { title: 'ADX', keys: ['adxPeriod', 'adxFavorableMin', 'adxFavorableMax', 'adxUnfavorable'] },
    { title: 'Bandas de Bollinger', keys: ['bollingerPeriod', 'bollingerMultiplier'] },
    { title: 'Puntuación', keys: ['passScore'] },
  ],
};

/** Traducción de los mensajes de los cores por campo y código (S1 de la auditoría). */
const COHERENCE_MESSAGES: Readonly<Record<string, string>> = {
  'Veto threshold must not exceed the healthy threshold': 'El valor de veto no puede superar el valor sano.',
  'Veto threshold must be strictly positive': 'El valor de veto debe ser mayor que 0.',
  'CC ceiling must not be below the general ceiling': 'El techo con excepción en Covered Call no puede ser menor que el general.',
};

function messageFor(issue: ThresholdIssue, coreId: ConfigurableCoreId, raw: string | undefined): string {
  if (raw !== undefined && raw.trim() === '') return 'Introduce un número.';
  // INDICADORES y el límite de histórico ya devuelven mensajes en español.
  if (coreId === 'INDICADORES') return issue.message;
  // C05: reglas de coherencia conocidas; el resto son rangos del esquema de política del core.
  return COHERENCE_MESSAGES[issue.message] ?? 'Valor fuera del rango permitido para este campo.';
}

const format = (value: number) => String(value);

export interface CoreThresholdsDialogProps {
  coreId: ConfigurableCoreId;
  thresholds: CoreThresholdsState;
  onClose: () => void;
}

/** Diálogo modal de configuración de umbrales de un core ([UMB-ED-01], [UMB-ED-05], [UMB-ED-09]). */
export const CoreThresholdsDialog: React.FC<CoreThresholdsDialogProps> = ({ coreId, thresholds, onClose }) => {
  const titleId = useId();
  const defaults = DEFAULT_CORE_THRESHOLDS[coreId];
  const saved = thresholds.config?.[coreId] as Record<string, number> | undefined;
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(THRESHOLD_KEYS[coreId].map((key) => [key, format(saved?.[key] ?? defaults[key]!)])));
  const [issues, setIssues] = useState<ThresholdIssue[]>([]);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => { firstField.current?.focus(); }, []);

  const values = useMemo(() => Object.fromEntries(Object.entries(draft)
    .map(([key, raw]) => [key, raw.trim() === '' ? Number.NaN : Number(raw)])), [draft]);

  const save = () => {
    const found = validateThresholds(coreId, values);
    setIssues(found);
    if (found.length > 0) return;
    thresholds.setCoreValues(coreId, values);
    onClose();
  };
  const reset = () => {
    setDraft(Object.fromEntries(THRESHOLD_KEYS[coreId].map((key) => [key, format(defaults[key]!)])));
    setIssues([]);
  };
  const changedCount = changedThresholds(coreId, { [coreId]: values }).length;

  // Portal en <body>: el diálogo no hereda el contenedor (span/li/details) ni su apilado o burbujeo de eventos.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" data-testid="core-thresholds-backdrop">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={`${titleId}-desc`} data-testid={`core-thresholds-dialog-${coreId}`}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
          if (e.key !== 'Tab') return;
          // Retiene el foco dentro del diálogo modal (aria-modal): Tab y Mayús+Tab ciclan entre sus controles.
          const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>('input, button:not([hidden]):not([tabindex="-1"])')]
            .filter((el) => !el.hasAttribute('disabled'));
          const first = focusable[0]; const last = focusable[focusable.length - 1];
          if (!first || !last) return;
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-lg border border-ss-border bg-ss-panel">
        <header className="space-y-1 border-b border-ss-border p-4">
          <h2 id={titleId} className="text-base font-bold text-ss-text">Configuración de {CORE_LABELS[coreId]}</h2>
          <p id={`${titleId}-desc`} className="text-xs text-ss-muted">
            Se aplica al próximo análisis. Los valores precargados son los predeterminados del proyecto; si los cambias,
            el resultado se marcará como «umbrales modificados por el usuario» y no corresponderá a la política aprobada.
          </p>
        </header>
        <form className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" noValidate
          onSubmit={(e) => { e.preventDefault(); save(); }}>
          {GROUPS[coreId].map((group, gi) => (
            <fieldset key={group.title} className="space-y-2">
              <legend className="text-xs font-semibold uppercase tracking-wide text-ss-muted">{group.title}</legend>
              {group.keys.map((key, ki) => {
                const spec = FIELDS[key]!;
                const fieldIssues = issues.filter((issue) => issue.field === key || (issue.field === '*' && gi === 0 && ki === 0));
                const modified = values[key] !== defaults[key];
                const errorId = `${titleId}-${key}-error`;
                return (
                  <div key={key} className="grid grid-cols-[1fr_auto] items-start gap-x-3 gap-y-0.5 text-xs" data-testid={`threshold-field-${key}`}>
                    <label htmlFor={`${titleId}-${key}`} className="text-ss-text">
                      {spec.label}{spec.unit ? <span className="text-ss-subtle"> ({spec.unit})</span> : null}
                    </label>
                    <input id={`${titleId}-${key}`} ref={gi === 0 && ki === 0 ? firstField : undefined} type="number" inputMode="decimal"
                      step={spec.step} value={draft[key]} aria-invalid={fieldIssues.length > 0}
                      aria-describedby={fieldIssues.length > 0 ? errorId : undefined}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                      className="w-24 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" />
                    <span className="text-ss-subtle tabular-nums">
                      Predeterminado: {format(defaults[key]!)}
                      {modified && <span data-testid={`threshold-modified-${key}`}> · <Badge size="sm" variant="warning">modificado</Badge></span>}
                    </span>
                    <span />
                    {fieldIssues.length > 0 && (
                      <p id={errorId} role="alert" className="col-span-2 text-ss-error">{fieldIssues.map((issue) => messageFor(issue, coreId, draft[key])).join(' ')}</p>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
        <footer className="flex flex-wrap items-center gap-2 border-t border-ss-border p-4">
          <Button type="button" size="sm" variant="ghost" onClick={reset}>Restablecer valores predeterminados</Button>
          <span className="text-xs text-ss-subtle tabular-nums" data-testid="threshold-changed-count">
            {changedCount === 0 ? 'Sin cambios respecto a los predeterminados' : `${changedCount} valor(es) modificados`}
          </span>
          <span className="ml-auto flex gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>Cancelar</Button>
            <Button type="button" size="sm" onClick={save}>Guardar</Button>
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
};

export interface ConfigureCoreButtonProps {
  coreId: string;
  thresholds: CoreThresholdsState | undefined;
}

/** Control «Configurar» junto a un core configurable; los demás cores no lo muestran ([UMB-ED-01-B]). */
export const ConfigureCoreButton: React.FC<ConfigureCoreButtonProps> = ({ coreId, thresholds }) => {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (!thresholds || !(CONFIGURABLE_CORES as readonly string[]).includes(coreId)) return null;
  const id = coreId as ConfigurableCoreId;
  const modified = changedThresholds(id, thresholds.config).length > 0;
  const close = () => { setOpen(false); opener.current?.focus(); };
  return (
    <>
      <button ref={opener} type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
        aria-label={`Configurar umbrales de ${CORE_LABELS[id]}`} data-testid={`configure-${id}`}
        className="rounded border border-ss-control px-1.5 py-0.5 text-[11px] text-ss-text hover:bg-ss-raised focus:outline-none focus:ring-2 focus:ring-ss-focus">
        Configurar
      </button>
      {modified && <span data-testid={`thresholds-modified-${id}`}><Badge size="sm" variant="warning">umbrales modificados</Badge></span>}
      {open && <CoreThresholdsDialog coreId={id} thresholds={thresholds} onClose={close} />}
    </>
  );
};
