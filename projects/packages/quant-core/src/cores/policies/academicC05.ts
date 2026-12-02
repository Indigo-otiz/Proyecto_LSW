/**
 * Política ACADÉMICA EXPERIMENTAL de C05 (FUNDAMENTAL e INSTITUCIONAL), versión 1.2.0.
 *
 * Qué es: convenciones de la propuesta C05 aceptadas por coordinación para el análisis y la simulación de SIXSEVEN.
 * Qué NO es:
 *  - NO es validación financiera: los valores no están calibrados ni defendidos con datos históricos (ver
 *    `docs/v2-fase5-politicas-fundamental-institucional.md`, columna «evidencia del umbral»).
 *  - NO es autorización de trading: no habilita transmisión de órdenes ni aprueba P-1.
 *  - NO es un criterio óptimo ni universal.
 *
 * Aprobación: versión 1.0.0 por el mensaje de coordinación «SIXSEVEN v2 — Resolución de fase 5 y política académica C05»
 * (2026-11-12), registrado en `docs/v2-fase5-politicas-fundamental-institucional.md` §0. Versión 1.1.0 por el mensaje de
 * coordinación del 2026-11-18 que autoriza ampliar la frescura de FUNDAMENTAL de 30 a 120 días, sin cambiar ningún otro
 * parámetro. Versión 1.2.0 por decisión del responsable del Change en la sesión de
 * trabajo del 2026-11-24, que autoriza añadir el mínimo de cobertura del historial de sesiones de INSTITUCIONAL
 * (`minVolumeHistoryCoverageFraction`) sin cambiar ningún parámetro vigente. A DIFERENCIA de 1.0.0 y 1.1.0 NO
 * procede de un mensaje de coordinación: no existe tal mensaje y no se inventa uno.
 * Identificador permanente: PENDIENTE (no se inventa).
 *
 * Versionado: la versión es COMPARTIDA por FUNDAMENTAL e INSTITUCIONAL; el id de ambas políticas pasa a `@1.2.0` aunque los
 * parámetros de FUNDAMENTAL no cambien en esta versión. El mecanismo de versionado no se altera.
 */
export const ACADEMIC_POLICY_C05_ID = 'SIXSEVEN-C05-ACADEMIC-EXPERIMENTAL';
export const ACADEMIC_POLICY_C05_VERSION = '1.2.0';
const APPROVAL_REF = 'DECISION-RESPONSABLE-2026-11-24 (decisión del responsable del Change que autoriza la versión 1.2.0, SIN mensaje de coordinación a diferencia de 1.0.0 y 1.1.0; base COORD-C05-1.1.0-2026-11-18 y COORD-FASE5-2026-11-12; ID permanente pendiente; aprobación académica experimental)';

const FUNDAMENTAL = {
  id: `${ACADEMIC_POLICY_C05_ID}/FUNDAMENTAL@${ACADEMIC_POLICY_C05_VERSION}`,
  approvalRef: APPROVAL_REF,
  maxDebtToEquity: 2.0,
  ccMaxDebtToEquity: 3.0,
  ccMinOperatingMargin: 0.12,
  minCurrentRatio: 1.0,
  minQuickRatio: 0.8,
  vetoCurrentRatio: 0.8,
  vetoQuickRatio: 0.5,
  ccLiquidityMinOperatingMargin: 0.15,
  /**
   * 120 días (10 368 000 s) desde la PUBLICACIÓN del dato, no desde su obtención (1.1.0; en 1.0.0 eran 30 días). Decisión académica
   * experimental: no garantiza cobertura continua entre presentaciones, que pueden superar este intervalo aun en plazo.
   */
  maxObservationAgeSeconds: 10_368_000,
  freshnessBasis: 'SOURCE_DATES',
} as const;

const INSTITUCIONAL = {
  id: `${ACADEMIC_POLICY_C05_ID}/INSTITUCIONAL@${ACADEMIC_POLICY_C05_VERSION}`,
  approvalRef: APPROVAL_REF,
  maxPcrCsp: 1.3,
  /** Informativo conforme al contrato vigente (no decide PASS/FAIL salvo denominador cero). */
  maxPcrOi: 1.3,
  unusualVolumeThreshold: 2.0,
  minCallOiConcentrationFraction: 0.25,
  /**
   * Cobertura mínima por métrica (INS-09). PROPUESTAS Y NO CALIBRADAS: su calibración sigue siendo tarea abierta
   * (ins04 4.4). Fijadas con la única evidencia disponible, medida contra Alpaca el 2026-11-19 sobre AAPL:
   *
   * | Vencimiento | Strikes utilizables | Volumen del día |
   * |---|---|---|
   * | 2026-12-31 (semanal) | 23/51 = 45,1 % | 55/102 = 53,9 % |
   * | 2026-12-18 (mensual) | 70/102 = 68,6 % | 92/204 = 45,1 % |
   * | 2027-01-15 (mensual) | 76/97 = 78,4 % | 110/194 = 56,7 % |
   *
   * 0.40 admite los tres vencimientos observados y rechaza cadenas donde más del 60 % del universo no es utilizable.
   * NO es una cota demostrada del sesgo de Max Pain: ese sesgo no es cuantificable sin los datos que faltan.
   */
  minOiCoverageFraction: 0.4,
  minVolumeCoverageFraction: 0.4,
  /**
   * Cobertura mínima del historial de sesiones del contrato OCC para la línea base de INS-04 (INS-11), como fracción
   * de las 20 sesiones previas solicitadas: 0.40 admite 8 o más. PROPUESTO Y NO CALIBRADO, igual que los dos mínimos
   * anteriores, con los que se mantiene deliberadamente la simetría; su calibración sigue siendo tarea abierta
   * (ins04 4.4). Única evidencia disponible, medida contra Alpaca el 2026-11-24 sobre AAPL con spot 354,24:
   *
   * | Contrato | Sesiones publicadas | Con este mínimo |
   * |---|---|---|
   * | AAPL261125P00355000 | 9/20 = 45,0 % | admitido |
   * | AAPL261127P00355000 | 20/20 = 100 % | admitido |
   * | AAPL261130P00355000 | 6/20 = 30,0 % | rechazado |
   *
   * NO es una cota demostrada del error de la media sobre un historial corto: ese error no es cuantificable sin las
   * sesiones que faltan.
   */
  minVolumeHistoryCoverageFraction: 0.4,
  /**
   * 1 hora para la cotización intradía, aplicada SOLO con la sesión regular abierta (INS-07). Fuera de sesión vale la
   * cotización de la última sesión cerrada. El interés abierto se fecha por su cierre oficial, sin esta regla.
   */
  maxObservationAgeSeconds: 3_600,
  freshnessBasis: 'SOURCE_DATES',
} as const;

export const ACADEMIC_POLICY_C05 = Object.freeze({
  id: ACADEMIC_POLICY_C05_ID,
  version: ACADEMIC_POLICY_C05_VERSION,
  approvedOn: '2026-11-24',
  approvalKind: 'ACADEMIC_EXPERIMENTAL',
  approvalRef: APPROVAL_REF,
  scope: 'Análisis y simulación de SIXSEVEN',
  notFinancialValidation: true,
  notTradingAuthorization: true,
  limitations: Object.freeze([
    'Aprobación académica experimental: no certifica los umbrales como criterio financiero óptimo ni validado universalmente.',
    'Los valores proceden de la propuesta C05 y no se calibraron con datos históricos propios.',
    'No autoriza la transmisión de órdenes ni constituye la aprobación de P-1.',
    'Identificador permanente de aprobación pendiente: la procedencia son los mensajes de coordinación del 2026-11-12 (1.0.0) y del 2026-11-18 (1.1.0), y una decisión del responsable del Change del 2026-11-24 (1.2.0), que NO cuenta con mensaje de coordinación.',
    'La frescura de FUNDAMENTAL (120 días desde la publicación) es una decisión académica experimental: no garantiza cobertura continua entre presentaciones.',
    'El mínimo de cobertura del historial de sesiones de INSTITUCIONAL (0,40 desde la 1.2.0) es propuesto y NO calibrado: se fijó por simetría con los mínimos de cobertura de cadena y no acota el error de una media calculada sobre menos sesiones.',
    'La frescura intradía de INSTITUCIONAL se aplica solo con la sesión regular abierta; fuera de sesión vale la cotización de la última sesión cerrada, resuelta con el horario regular y SIN calendario de festivos ni cierres anticipados.',
  ]),
  fundamental: Object.freeze(FUNDAMENTAL),
  institucional: Object.freeze(INSTITUCIONAL),
});

/** Sufijo del identificador de una política derivada modificada por el usuario ([POL-02]). */
export const USER_MODIFIED_POLICY_SUFFIX = '+USER_MODIFIED';
/** Umbral publicado junto al identificador de una política derivada: nunca se presenta como aprobada ([POL-02]). */
export const USER_MODIFIED_POLICY_THRESHOLD = 'política derivada modificada por el usuario (no aprobada)';
