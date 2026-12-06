export * from './types.js';
export * from './coreRegistry.js';
export * from './confluence.js';
export * from './iaFallback.js';
// Plugins analíticos (C02–C07). Reexport sin efectos: el registro es explícito del integrador.
export { strategyPropiaCore, STRATEGY_PROPIA_DEFAULT_BANDS } from './strategyPropia/index.js';
export { technicalCore } from './tecnico/index.js';
export * from './observations/index.js';
export { indicadoresPlugin } from './indicadores/index.js';
// Parámetros declarables de INDICADORES ([IND-15]/[IND-16]): predeterminados D05, validación y histórico mínimo.
export {
  INDICADORES_DEFAULT_PARAMETERS, dominantIndicadoresHistoryParameter, requiredIndicadoresBars, validateIndicadoresParameters,
} from './indicadores/index.js';
export type { IndicadoresParameters, IndicadoresParameterKey, IndicadoresParameterIssue } from './indicadores/index.js';
export { fundamentalCore, validateFundamentalPolicy } from './fundamental/index.js';
export { institucionalCore, validateInstitutionalPolicy } from './institucional/index.js';
export { noticiasPlugin } from './noticias/index.js';
export { monteCarloPlugin } from './monteCarlo/index.js';
export {
  ACADEMIC_POLICY_C05, ACADEMIC_POLICY_C05_ID, ACADEMIC_POLICY_C05_VERSION, USER_MODIFIED_POLICY_SUFFIX,
} from './policies/academicC05.js';
