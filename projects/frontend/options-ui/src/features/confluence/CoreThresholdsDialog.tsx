import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { CORE_LABELS } from './confluenceTypes';
import {
  CONFIGURABLE_CORES, DEFAULT_CORE_THRESHOLDS, FIELD_BOUNDS, FORM_KEYS, changedThresholds, validateThresholds,
  type ConfigurableCoreId, type ThresholdIssue,
} from './coreThresholds';
import type { CoreThresholdsState } from './CoreThresholdsContext';

interface FieldSpec { label: string; step: number; unit?: string; hint: string }
interface GroupSpec { title: string; keys: readonly string[] }

/** Etiquetas, explicación breve y agrupación de los campos editables ([UMB-ED-02], design D8). Máximo 8 campos por core. */
const FIELDS: Readonly<Record<string, FieldSpec>> = {
  // Estrategia propia
  cspMinAnnualizedReturn: { label: 'Rendimiento anualizado mínimo (Cash-Secured Put)', step: 0.01, unit: 'fracción anual', hint: 'Solo CSP: la prima neta anualizada debe alcanzarlo (0.10 = 10 %). En Covered Call el mínimo es fijo del core.' },
  dteMin: { label: 'DTE mínimo', step: 1, unit: 'días', hint: 'Días al vencimiento (UTC, inclusivo). Por debajo, el contrato no cumple EP-04.' },
  dteMax: { label: 'DTE máximo', step: 1, unit: 'días', hint: 'Días al vencimiento (UTC, inclusivo). Por encima, el contrato no cumple EP-04.' },
  deltaMin: { label: 'Delta mínimo', step: 0.01, unit: 'magnitud', hint: 'Se aplica con el signo del contrato: CALL positivo, PUT negativo (−máx a −mín).' },
  deltaMax: { label: 'Delta máximo', step: 0.01, unit: 'magnitud', hint: 'Misma magnitud para CALL y PUT; en PUT el core la evalúa como negativa.' },
  // Soportes y resistencias
  pivotLeft: { label: 'Velas a la izquierda del pivote', step: 1, unit: 'velas', hint: 'Velas previas que confirman un máximo o mínimo local.' },
  pivotRight: { label: 'Velas a la derecha del pivote', step: 1, unit: 'velas', hint: 'Velas posteriores que confirman el pivote.' },
  minTouchSeparationBars: { label: 'Separación mínima entre toques', step: 1, unit: 'velas', hint: 'Dos toques del mismo nivel más cercanos que esto cuentan como uno.' },
  levelToleranceFraction: { label: 'Tolerancia del nivel', step: 0.001, unit: 'fracción del precio', hint: 'Ancho de la zona que agrupa pivotes en un nivel (0.01 = 1 %).' },
  ccMaxDistanceFraction: { label: 'Distancia máxima a la resistencia (Covered Call)', step: 0.005, unit: 'fracción', hint: 'Solo CC: distancia del spot a la resistencia más cercana que se admite.' },
  // Noticias y earnings
  lookbackHours: { label: 'Ventana de noticias', step: 1, unit: 'horas', hint: 'Solo cuentan noticias dentro de esta ventana (máximo 72 h: lo que descarga el feed).' },
  freshnessLimitHours: { label: 'Antigüedad máxima de los datos', step: 1, unit: 'horas', hint: 'Si los datos son más antiguos, el core queda en DEGRADED (no vota).' },
  // Monte Carlo
  minPoP: { label: 'PoP mínima para PASS', step: 0.05, unit: 'fracción', hint: 'Umbral de decisión sobre la PoP simulada; no es la PoP ni se ingresa como resultado.' },
  annualDrift: { label: 'Deriva anual del modelo', step: 0.01, unit: 'fracción anual', hint: 'Supuesto del movimiento medio del precio, no una predicción; 0 = sin deriva.' },
  // Fundamental
  maxDebtToEquity: { label: 'Deuda/capital máxima', step: 0.1, unit: '×', hint: 'PASS si deuda/capital es menor o igual.' },
  ccMaxDebtToEquity: { label: 'Deuda/capital máxima con excepción en Covered Call', step: 0.1, unit: '×', hint: 'Solo CC: techo alternativo si el margen operativo lo respalda.' },
  ccMinOperatingMargin: { label: 'Margen operativo mínimo para la excepción en Covered Call', step: 0.01, unit: 'fracción', hint: 'Solo CC: margen exigido para usar el techo alternativo.' },
  minCurrentRatio: { label: 'Current ratio mínimo (zona sana)', step: 0.05, hint: 'Liquidez sana si el current ratio lo alcanza.' },
  minQuickRatio: { label: 'Quick ratio mínimo (zona sana)', step: 0.05, hint: 'Liquidez sana si el quick ratio lo alcanza.' },
  vetoCurrentRatio: { label: 'Current ratio de veto', step: 0.05, hint: 'Por debajo: liquidez crítica (FAIL con veto).' },
  vetoQuickRatio: { label: 'Quick ratio de veto', step: 0.05, hint: 'Por debajo: liquidez crítica (FAIL con veto).' },
  ccLiquidityMinOperatingMargin: { label: 'Margen operativo mínimo para liquidez en Covered Call', step: 0.01, unit: 'fracción', hint: 'Solo CC: margen que compensa liquidez ajustada.' },
  // Flujo institucional
  maxPcrCsp: { label: 'Put/Call ratio máximo (Cash-Secured Put)', step: 0.05, hint: 'Solo CSP: PASS si el Put/Call de volumen es menor o igual.' },
  unusualVolumeThreshold: { label: 'Volumen inusual (veces la media de 20 días)', step: 0.1, unit: '×', hint: 'Alerta si el volumen del día alcanza este múltiplo de la media.' },
  minCallOiConcentrationFraction: { label: 'Concentración mínima de interés abierto Call', step: 0.05, unit: 'fracción', hint: 'Solo CC: concentración de interés abierto que cuenta como barrera.' },
  minOiCoverageFraction: { label: 'Cobertura mínima de interés abierto', step: 0.05, unit: 'fracción', hint: 'Fracción mínima de strikes con interés abierto utilizable.' },
  minVolumeCoverageFraction: { label: 'Cobertura mínima de volumen', step: 0.05, unit: 'fracción', hint: 'Fracción mínima de contratos con volumen publicado.' },
  minVolumeHistoryCoverageFraction: { label: 'Cobertura mínima del historial de volumen del contrato', step: 0.05, unit: 'fracción', hint: 'Fracción mínima de las 20 sesiones previas publicadas.' },
  // Indicadores técnicos (el contrato admite 16 parámetros; se editan estos 8)
  rsiPeriod: { label: 'Periodo RSI', step: 1, unit: 'velas', hint: 'Velas del cálculo del RSI.' },
  rsiLower: { label: 'Nivel inferior RSI', step: 1, hint: 'Por debajo se considera sobreventa.' },
  rsiUpper: { label: 'Nivel superior RSI', step: 1, hint: 'Por encima se considera sobrecompra.' },
  emaShort: { label: 'EMA corta', step: 1, unit: 'velas', hint: 'Periodo de la media corta (menor que la media).' },
  emaMedium: { label: 'EMA media', step: 1, unit: 'velas', hint: 'Periodo de la media intermedia.' },
  emaLong: { label: 'EMA larga', step: 1, unit: 'velas', hint: 'Periodo de la media larga; fija el histórico necesario.' },
  bollingerMultiplier: { label: 'Multiplicador de Bollinger', step: 0.1, unit: 'σ', hint: 'Desviaciones estándar de las bandas.' },
  passScore: { label: 'Puntuación mínima para PASS', step: 0.05, hint: 'Puntuación (0 a 1) que debe alcanzar el core.' },
};

const GROUPS: Readonly<Record<ConfigurableCoreId, readonly GroupSpec[]>> = {
  ESTRATEGIA_PROPIA: [
    { title: 'Rentabilidad', keys: ['cspMinAnnualizedReturn'] },
    { title: 'DTE', keys: ['dteMin', 'dteMax'] },
    { title: 'Delta', keys: ['deltaMin', 'deltaMax'] },
  ],
  TECNICO: [
    { title: 'Pivotes', keys: ['pivotLeft', 'pivotRight', 'minTouchSeparationBars'] },
    { title: 'Niveles', keys: ['levelToleranceFraction', 'ccMaxDistanceFraction'] },
  ],
  INDICADORES: [
    { title: 'RSI', keys: ['rsiPeriod', 'rsiLower', 'rsiUpper'] },
    { title: 'Medias exponenciales', keys: ['emaShort', 'emaMedium', 'emaLong'] },
    { title: 'Bandas de Bollinger', keys: ['bollingerMultiplier'] },
    { title: 'Puntuación', keys: ['passScore'] },
  ],
  FUNDAMENTAL: [
    { title: 'Apalancamiento y márgenes', keys: ['maxDebtToEquity', 'ccMaxDebtToEquity', 'ccMinOperatingMargin', 'ccLiquidityMinOperatingMargin'] },
    { title: 'Liquidez', keys: ['minCurrentRatio', 'minQuickRatio', 'vetoCurrentRatio', 'vetoQuickRatio'] },
  ],
  INSTITUCIONAL: [
    { title: 'Put/Call ratio y volumen', keys: ['maxPcrCsp', 'unusualVolumeThreshold', 'minCallOiConcentrationFraction'] },
    { title: 'Cobertura de la cadena', keys: ['minOiCoverageFraction', 'minVolumeCoverageFraction'] },
    { title: 'Historial del contrato', keys: ['minVolumeHistoryCoverageFraction'] },
  ],
  NOTICIAS: [
    { title: 'Ventana y frescura', keys: ['lookbackHours', 'freshnessLimitHours'] },
  ],
  MONTE_CARLO: [
    { title: 'Simulación', keys: ['minPoP', 'annualDrift'] },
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
  if (coreId !== 'FUNDAMENTAL' && coreId !== 'INSTITUCIONAL') return issue.message;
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
  const formKeys = FORM_KEYS[coreId];
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(formKeys.map((key) => [key, format(saved?.[key] ?? defaults[key]!)])));
  const [issues, setIssues] = useState<ThresholdIssue[]>([]);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => { firstField.current?.focus(); }, []);

  const values = useMemo(() => Object.fromEntries(Object.entries(draft)
    .map(([key, raw]) => [key, raw.trim() === '' ? Number.NaN : Number(raw)])), [draft]);

  // Las claves válidas que el formulario no muestra (si existen) se conservan; se validan junto con las visibles.
  const merged = useMemo(() => ({
    ...Object.fromEntries(Object.entries(saved ?? {}).filter(([key]) => !formKeys.includes(key))), ...values,
  }), [saved, formKeys, values]);
  const save = () => {
    const found = validateThresholds(coreId, merged);
    setIssues(found);
    if (found.length > 0) return;
    thresholds.setCoreValues(coreId, merged);
    onClose();
  };
  const reset = () => {
    setDraft(Object.fromEntries(formKeys.map((key) => [key, format(defaults[key]!)])));
    setIssues([]);
  };
  const changedCount = changedThresholds(coreId, { [coreId]: merged }).length;
  const unmapped = issues.filter((issue) => issue.field !== '*' && !formKeys.includes(issue.field));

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
                const bound = FIELD_BOUNDS[key];
                const fieldIssues = issues.filter((issue) => issue.field === key || (issue.field === '*' && gi === 0 && ki === 0));
                const modified = values[key] !== defaults[key];
                const errorId = `${titleId}-${key}-error`;
                return (
                  <div key={key} className="grid grid-cols-[1fr_auto] items-start gap-x-3 gap-y-0.5 text-xs" data-testid={`threshold-field-${key}`}>
                    <label htmlFor={`${titleId}-${key}`} className="text-ss-text">
                      {spec.label}{spec.unit ? <span className="text-ss-subtle"> ({spec.unit})</span> : null}
                    </label>
                    <input id={`${titleId}-${key}`} ref={gi === 0 && ki === 0 ? firstField : undefined} type="number" inputMode="decimal"
                      step={spec.step} {...(bound ? { min: bound.min, max: bound.max } : {})} value={draft[key]} aria-invalid={fieldIssues.length > 0}
                      aria-describedby={fieldIssues.length > 0 ? errorId : undefined}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                      className="w-24 rounded border border-ss-border bg-ss-bg px-2 py-1 tabular-nums" />
                    <span className="text-ss-subtle tabular-nums">
                      Predeterminado: {format(defaults[key]!)}{bound ? ` · rango ${bound.min} a ${bound.max}` : ''}
                      {modified && <span data-testid={`threshold-modified-${key}`}> · <Badge size="sm" variant="warning">modificado</Badge></span>}
                    </span>
                    <span />
                    <p className="col-span-2 text-ss-muted" data-testid={`threshold-hint-${key}`}>{spec.hint}</p>
                    {fieldIssues.length > 0 && (
                      <p id={errorId} role="alert" className="col-span-2 text-ss-error">{fieldIssues.map((issue) => messageFor(issue, coreId, draft[key])).join(' ')}</p>
                    )}
                  </div>
                );
              })}
            </fieldset>
          ))}
          {unmapped.length > 0 && (
            <p role="alert" className="text-xs text-ss-error">{unmapped.map((issue) => issue.message).join(' ')}</p>
          )}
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
  /** Marca corta («modificado») para columnas estrechas; el significado no cambia. */
  compact?: boolean;
}

/** Control «Configurar» junto a un core configurable; los demás cores no lo muestran ([UMB-ED-01-B]). */
export const ConfigureCoreButton: React.FC<ConfigureCoreButtonProps> = ({ coreId, thresholds, compact = false }) => {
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
      {modified && <span data-testid={`thresholds-modified-${id}`} title="Umbrales modificados por el usuario"><Badge size="sm" variant="warning">{compact ? 'modificado' : 'umbrales modificados'}</Badge></span>}
      {open && <CoreThresholdsDialog coreId={id} thresholds={thresholds} onClose={close} />}
    </>
  );
};
