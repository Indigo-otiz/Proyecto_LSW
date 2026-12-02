/**
 * Umbrales editables de los cores (`v2-umbrales-editables-cores`, [UMB-ED-02]): campos, predeterminados del
 * proyecto, detección de cambios, política derivada y validación. La validación delega en `quant-core`
 * ([UMB-ED-03]); la UI solo añade el límite del histórico que la aplicación carga ([UMB-ED-04]).
 */
import {
  ACADEMIC_POLICY_C05,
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

export type FundamentalThresholdKey = typeof FUNDAMENTAL_THRESHOLD_KEYS[number];
export type InstitutionalThresholdKey = typeof INSTITUTIONAL_THRESHOLD_KEYS[number];
export type IndicatorThresholdKey = keyof IndicadoresParameters;

/** Cores cuyos umbrales puede editar el usuario en este Change. */
export const CONFIGURABLE_CORES = ['FUNDAMENTAL', 'INSTITUCIONAL', 'INDICADORES'] as const;
export type ConfigurableCoreId = typeof CONFIGURABLE_CORES[number];

export interface CoreThresholdConfig {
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
  FUNDAMENTAL: pick(ACADEMIC_POLICY_C05.fundamental, FUNDAMENTAL_THRESHOLD_KEYS),
  INSTITUCIONAL: pick(ACADEMIC_POLICY_C05.institucional, INSTITUTIONAL_THRESHOLD_KEYS),
  INDICADORES: pick(INDICADORES_DEFAULT_PARAMETERS, INDICATOR_THRESHOLD_KEYS),
});

export const THRESHOLD_KEYS: Readonly<Record<ConfigurableCoreId, readonly string[]>> = Object.freeze({
  FUNDAMENTAL: FUNDAMENTAL_THRESHOLD_KEYS,
  INSTITUCIONAL: INSTITUTIONAL_THRESHOLD_KEYS,
  INDICADORES: INDICATOR_THRESHOLD_KEYS,
});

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
  const policy = derivedPolicy(coreId, { [coreId]: values } as CoreThresholdConfig);
  const issues = coreId === 'FUNDAMENTAL' ? validateFundamentalPolicy(policy) : validateInstitutionalPolicy(policy);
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
