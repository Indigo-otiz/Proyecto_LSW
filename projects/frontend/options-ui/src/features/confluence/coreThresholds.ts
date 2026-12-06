/**
 * Umbrales editables de los cores (`v2-umbrales-editables-cores`, [UMB-ED-02]): campos, predeterminados del
 * proyecto, detección de cambios, política derivada y validación. La validación delega en `quant-core`
 * ([UMB-ED-03]); la UI solo añade el límite del histórico que la aplicación carga ([UMB-ED-04]).
 */
import {
  ACADEMIC_POLICY_C05,
  STRATEGY_PROPIA_DEFAULT_BANDS,
  INDICADORES_DEFAULT_PARAMETERS,
  USER_MODIFIED_POLICY_SUFFIX,
  dominantIndicadoresHistoryParameter,
  requiredIndicadoresBars,
  validateFundamentalPolicy,
  validateIndicadoresParameters,
  validateInstitutionalPolicy,
  type IndicadoresParameters,
} from '@sixseven/quant-core/cores';

export const FUNDAMENTAL_THRESHOLD_KEYS = [
  'maxDebtToEquity', 'ccMaxDebtToEquity', 'ccMinOperatingMargin', 'minCurrentRatio', 'minQuickRatio',
  'vetoCurrentRatio', 'vetoQuickRatio', 'ccLiquidityMinOperatingMargin',
] as const;
export const INSTITUTIONAL_THRESHOLD_KEYS = [
  'maxPcrCsp', 'unusualVolumeThreshold', 'minCallOiConcentrationFraction', 'minOiCoverageFraction', 'minVolumeCoverageFraction',
  'minVolumeHistoryCoverageFraction',
] as const;
export const INDICATOR_THRESHOLD_KEYS = Object.keys(INDICADORES_DEFAULT_PARAMETERS) as (keyof IndicadoresParameters)[];
/**
 * Umbrales ya soportados por el contrato de entrada de cada core nuevo (sin tocar `quant-core`):
 * - ESTRATEGIA_PROPIA: `policy.cspMinAnnualizedReturn` (solo CSP; el 18 % de CC es una constante del evaluador) y las bandas
 *   de selección EP-04 (DTE) y EP-05 (|Delta|, con el signo del contrato) que ahora admite la política del evaluador.
 * - TECNICO: `technicalInput.policy` (pivotes, separación de toques, tolerancia de nivel y distancia máxima CC).
 * - NOTICIAS: `lookbackHours` y `freshnessLimitSeconds` de la entrada del core (el UI los expresa en horas).
 * - MONTE_CARLO: `policy.minPoP` y la deriva anual del supuesto de mercado (`drift.annualRate`).
 */
export const STRATEGY_THRESHOLD_KEYS = ['cspMinAnnualizedReturn', 'dteMin', 'dteMax', 'deltaMin', 'deltaMax'] as const;
export const TECHNICAL_THRESHOLD_KEYS = ['pivotLeft', 'pivotRight', 'minTouchSeparationBars', 'levelToleranceFraction', 'ccMaxDistanceFraction'] as const;
export const NEWS_THRESHOLD_KEYS = ['lookbackHours', 'freshnessLimitHours'] as const;
export const MONTE_CARLO_THRESHOLD_KEYS = ['minPoP', 'annualDrift'] as const;

export type FundamentalThresholdKey = typeof FUNDAMENTAL_THRESHOLD_KEYS[number];
export type InstitutionalThresholdKey = typeof INSTITUTIONAL_THRESHOLD_KEYS[number];
export type IndicatorThresholdKey = keyof IndicadoresParameters;

/** Cores cuyos umbrales puede editar el usuario en este Change. */
export const CONFIGURABLE_CORES = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'] as const;
export type ConfigurableCoreId = typeof CONFIGURABLE_CORES[number];

export interface CoreThresholdConfig {
  ESTRATEGIA_PROPIA?: Partial<Record<typeof STRATEGY_THRESHOLD_KEYS[number], number>>;
  TECNICO?: Partial<Record<typeof TECHNICAL_THRESHOLD_KEYS[number], number>>;
  NOTICIAS?: Partial<Record<typeof NEWS_THRESHOLD_KEYS[number], number>>;
  MONTE_CARLO?: Partial<Record<typeof MONTE_CARLO_THRESHOLD_KEYS[number], number>>;
  FUNDAMENTAL?: Partial<Record<FundamentalThresholdKey, number>>;
  INSTITUCIONAL?: Partial<Record<InstitutionalThresholdKey, number>>;
  INDICADORES?: Partial<IndicadoresParameters>;
}

type Values = Readonly<Record<string, number>>;

function pick(source: Readonly<Record<string, unknown>>, keys: readonly string[]): Values {
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, source[key] as number])));
}

/** Predeterminados del proyecto: política académica C05 vigente y parámetros D05 de INDICADORES. */
export const DEFAULT_CORE_THRESHOLDS: Readonly<Record<ConfigurableCoreId, Values>> = Object.freeze({
  // Valores vigentes hoy en el proveedor local y en el controlador de feeds (el UI no inventa predeterminados).
  // Las bandas salen del propio evaluador (una sola fuente): DTE 30–45 y |Delta| 0.20–0.35.
  ESTRATEGIA_PROPIA: Object.freeze({ cspMinAnnualizedReturn: 0.1, ...STRATEGY_PROPIA_DEFAULT_BANDS }),
  TECNICO: Object.freeze({ pivotLeft: 3, pivotRight: 3, minTouchSeparationBars: 3, levelToleranceFraction: 0.01, ccMaxDistanceFraction: 0.05 }),
  NOTICIAS: Object.freeze({ lookbackHours: 72, freshnessLimitHours: 24 }),
  MONTE_CARLO: Object.freeze({ minPoP: 0.7, annualDrift: 0 }),
  FUNDAMENTAL: pick(ACADEMIC_POLICY_C05.fundamental, FUNDAMENTAL_THRESHOLD_KEYS),
  INSTITUCIONAL: pick(ACADEMIC_POLICY_C05.institucional, INSTITUTIONAL_THRESHOLD_KEYS),
  INDICADORES: pick(INDICADORES_DEFAULT_PARAMETERS, INDICATOR_THRESHOLD_KEYS),
});

export const THRESHOLD_KEYS: Readonly<Record<ConfigurableCoreId, readonly string[]>> = Object.freeze({
  ESTRATEGIA_PROPIA: STRATEGY_THRESHOLD_KEYS,
  TECNICO: TECHNICAL_THRESHOLD_KEYS,
  NOTICIAS: NEWS_THRESHOLD_KEYS,
  MONTE_CARLO: MONTE_CARLO_THRESHOLD_KEYS,
  FUNDAMENTAL: FUNDAMENTAL_THRESHOLD_KEYS,
  INSTITUCIONAL: INSTITUTIONAL_THRESHOLD_KEYS,
  INDICADORES: INDICATOR_THRESHOLD_KEYS,
});

/**
 * Campos que muestra el formulario de cada core: como máximo MAX_FORM_FIELDS, los más útiles e interpretables. Las claves
 * restantes de `THRESHOLD_KEYS` siguen siendo válidas en la configuración (p. ej. por programa) pero no se editan en pantalla.
 * INDICADORES conserva sus 16 parámetros en el contrato; el formulario muestra 8: RSI (periodo y niveles), las tres EMA,
 * el multiplicador de Bollinger y la puntuación mínima. MACD, ADX y el periodo de Bollinger quedan en sus valores convencionales.
 */
export const MAX_FORM_FIELDS = 8;
export const FORM_KEYS: Readonly<Record<ConfigurableCoreId, readonly string[]>> = Object.freeze({
  ESTRATEGIA_PROPIA: STRATEGY_THRESHOLD_KEYS,
  TECNICO: TECHNICAL_THRESHOLD_KEYS,
  INDICADORES: ['rsiPeriod', 'rsiLower', 'rsiUpper', 'emaShort', 'emaMedium', 'emaLong', 'bollingerMultiplier', 'passScore'],
  FUNDAMENTAL: FUNDAMENTAL_THRESHOLD_KEYS,
  INSTITUCIONAL: INSTITUTIONAL_THRESHOLD_KEYS,
  NOTICIAS: NEWS_THRESHOLD_KEYS,
  MONTE_CARLO: MONTE_CARLO_THRESHOLD_KEYS,
});

/** Límites de la interfaz para los cores nuevos (más estrechos que los del esquema del core, que solo exige validez). */
export interface FieldBound { min: number; max: number; integer?: boolean }
export const FIELD_BOUNDS: Readonly<Record<string, FieldBound>> = Object.freeze({
  cspMinAnnualizedReturn: { min: 0, max: 1 },
  // DTE: al menos 1 día (un contrato vencido no es candidato) y como mucho 365 (Monte Carlo admite hasta 366).
  dteMin: { min: 1, max: 365, integer: true },
  dteMax: { min: 1, max: 365, integer: true },
  // Delta en magnitud: el evaluador le aplica el signo (CALL +, PUT −).
  deltaMin: { min: 0.05, max: 0.95 },
  deltaMax: { min: 0.05, max: 0.95 },
  pivotLeft: { min: 1, max: 20, integer: true },
  pivotRight: { min: 1, max: 20, integer: true },
  minTouchSeparationBars: { min: 1, max: 50, integer: true },
  levelToleranceFraction: { min: 0.001, max: 0.05 },
  ccMaxDistanceFraction: { min: 0.005, max: 0.2 },
  // La ventana no puede exceder las 72 h que el feed descarga (un valor mayor aparentaría noticias que no se pidieron).
  lookbackHours: { min: 1, max: 72, integer: true },
  freshnessLimitHours: { min: 1, max: 72, integer: true },
  minPoP: { min: 0.5, max: 0.95 },
  annualDrift: { min: -0.2, max: 0.2 },
});
const BOUNDED_CORES: readonly ConfigurableCoreId[] = ['ESTRATEGIA_PROPIA', 'TECNICO', 'NOTICIAS', 'MONTE_CARLO'];

/** Máximo de velas cerradas que la aplicación puede aportar con el histórico diario que solicita ([UMB-ED-04]). */
export const UI_MAX_INDICATOR_BARS = 280;

export interface ThresholdChange { key: string; used: number; defaultValue: number }

/** Parámetros cuyo valor difiere del predeterminado, en el orden de los campos ([UMB-ED-05-B]: igual = no modificado). */
export function changedThresholds(coreId: ConfigurableCoreId, config: CoreThresholdConfig | undefined): ThresholdChange[] {
  const values = (config?.[coreId] ?? {}) as Record<string, unknown>;
  const defaults = DEFAULT_CORE_THRESHOLDS[coreId];
  return THRESHOLD_KEYS[coreId].flatMap((key) => {
    if (!(key in values)) return [];
    const used = values[key] as number;
    return Object.is(used, defaults[key]) || used === defaults[key] ? [] : [{ key, used, defaultValue: defaults[key]! }];
  });
}

/** Configuración restringida a los campos editables del core (descarta claves ajenas a [UMB-ED-02]). */
export function editableValues(coreId: ConfigurableCoreId, config: CoreThresholdConfig | undefined): Record<string, number> {
  const values = (config?.[coreId] ?? {}) as Record<string, unknown>;
  return Object.fromEntries(THRESHOLD_KEYS[coreId].filter((key) => key in values).map((key) => [key, values[key] as number]));
}

/** Sufijo único de política derivada: el core lo reconoce para no publicarla como aprobada ([POL-02]). */
export const USER_MODIFIED_SUFFIX = USER_MODIFIED_POLICY_SUFFIX;

/** Política C05 derivada ([POL-02]): sustituye solo los campos editables y declara que no está aprobada. */
export function derivedPolicy(coreId: 'FUNDAMENTAL' | 'INSTITUCIONAL', config: CoreThresholdConfig | undefined): Record<string, unknown> {
  const base = coreId === 'FUNDAMENTAL' ? ACADEMIC_POLICY_C05.fundamental : ACADEMIC_POLICY_C05.institucional;
  return { ...base, ...editableValues(coreId, config), id: `${base.id}${USER_MODIFIED_SUFFIX}`,
    approvalRef: `USER_MODIFIED — sin aprobación; deriva de ${base.id}` };
}

export interface ThresholdIssue { field: string; code: string; message: string }

/**
 * Validación de la configuración de un core con las reglas del core ([UMB-ED-03]) y, para INDICADORES, el límite
 * del histórico de la aplicación ([UMB-ED-04]). `field` es el nombre del campo editable; lista vacía si es válida.
 */
export function validateThresholds(coreId: ConfigurableCoreId, values: Record<string, unknown>): ThresholdIssue[] {
  const field = (path: string) => path.replace(/^(policy|parameters)\.?/, '') || '*';
  if (BOUNDED_CORES.includes(coreId)) {
    const issues: ThresholdIssue[] = [];
    for (const key of THRESHOLD_KEYS[coreId]) {
      if (!(key in values)) continue;
      const value = values[key];
      const bound = FIELD_BOUNDS[key]!;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ field: key, code: 'INVALID_DATA', message: 'Debe ser un número finito.' });
      } else if (value < bound.min || value > bound.max) {
        issues.push({ field: key, code: 'OUT_OF_RANGE', message: `Debe estar entre ${bound.min} y ${bound.max}.` });
      } else if (bound.integer && !Number.isInteger(value)) {
        issues.push({ field: key, code: 'NOT_INTEGER', message: 'Debe ser un número entero.' });
      }
    }
    // Relaciones entre umbrales (el mínimo no puede superar al máximo), con los predeterminados para el campo ausente.
    if (coreId === 'ESTRATEGIA_PROPIA') {
      const d = DEFAULT_CORE_THRESHOLDS.ESTRATEGIA_PROPIA;
      const pick = (key: string) => (typeof values[key] === 'number' ? values[key] as number : d[key]!);
      if (!issues.some((i) => i.field === 'dteMin' || i.field === 'dteMax') && pick('dteMin') > pick('dteMax')) {
        issues.push({ field: 'dteMax', code: 'MIN_ABOVE_MAX', message: 'El DTE mínimo no puede superar al máximo.' });
      }
      if (!issues.some((i) => i.field === 'deltaMin' || i.field === 'deltaMax') && pick('deltaMin') > pick('deltaMax')) {
        issues.push({ field: 'deltaMax', code: 'MIN_ABOVE_MAX', message: 'El Delta mínimo no puede superar al máximo.' });
      }
    }
    return issues;
  }
  if (coreId === 'INDICADORES') {
    const issues: ThresholdIssue[] = validateIndicadoresParameters(values)
      .map((issue) => ({ field: field(issue.path), code: issue.code, message: issue.message }));
    if (issues.length === 0) {
      const required = requiredIndicadoresBars(values as Partial<IndicadoresParameters>);
      if (required > UI_MAX_INDICATOR_BARS) {
        issues.push({ field: dominantIndicadoresHistoryParameter(values as Partial<IndicadoresParameters>), code: 'UI_HISTORY_LIMIT',
          message: `Se requerirían ${required} velas y el máximo admitido es ${UI_MAX_INDICATOR_BARS}.` });
      }
    }
    return issues;
  }
  const policyCore = coreId as 'FUNDAMENTAL' | 'INSTITUCIONAL';
  const policy = derivedPolicy(policyCore, { [policyCore]: values } as CoreThresholdConfig);
  const issues = policyCore === 'FUNDAMENTAL' ? validateFundamentalPolicy(policy) : validateInstitutionalPolicy(policy);
  return issues.map((issue) => ({ field: field(issue.path), code: issue.code, message: issue.message }));
}

/** Dos configuraciones son equivalentes si cambian los mismos campos a los mismos valores ([UMB-ED-07]). */
export function sameThresholdConfig(a: CoreThresholdConfig | undefined, b: CoreThresholdConfig | undefined): boolean {
  return CONFIGURABLE_CORES.every((id) => JSON.stringify(changedThresholds(id, a)) === JSON.stringify(changedThresholds(id, b)));
}

/** Configuración reducida a los campos que difieren de los predeterminados; `undefined` si no hay cambios. */
export function effectiveThresholdConfig(config: CoreThresholdConfig | undefined): CoreThresholdConfig | undefined {
  const out: Record<string, Record<string, number>> = {};
  for (const id of CONFIGURABLE_CORES) {
    const changes = changedThresholds(id, config);
    if (changes.length > 0) out[id] = Object.fromEntries(changes.map((c) => [c.key, c.used]));
  }
  return Object.keys(out).length > 0 ? out as CoreThresholdConfig : undefined;
}
