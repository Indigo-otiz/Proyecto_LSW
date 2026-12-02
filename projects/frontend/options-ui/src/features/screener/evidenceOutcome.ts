import type { CoreEvidence } from '@sixseven/contracts';

/**
 * [UMB-UI-02], [UMB-UI-04..07] Resultado visual de una métrica frente a su umbral. `null` = métrica informativa o criterio no
 * determinable a partir de la evidencia: la interfaz no inventa un criterio.
 */
export type EvidenceOutcome = 'PASS' | 'FAIL' | null;

type Comparator = '>=' | '<=' | '>' | '<' | '=';

/** Valores con los que los cores declaran ausencia explícita del dato. */
const MISSING = new Set(['NOT_PROVIDED', 'NO_DISPONIBLE', 'N/A', 'NA', 'UNAVAILABLE']);

/**
 * Umbrales numéricos sin operador cuya dirección está fijada por la política del core para esa métrica
 * (minPoP de Monte Carlo, umbral de C04, velas mínimas; límites de frescura y antigüedad). Se reconocen por sufijo
 * del nombre de métrica, sin distinguir mayúsculas. Sentimiento y riesgo de asignación quedan fuera: su dirección depende de CSP/CC.
 */
const DECLARED_DIRECTION: ReadonlyArray<readonly [suffix: string, cmp: Comparator]> = [
  ['probabilityOfProfit', '>='],
  ['rawScore', '>='],
  ['closedCandles', '>='],
  ['freshnessSeconds', '<='],
  ['ageSeconds', '<='],
];

/**
 * Métricas cuyo umbral publicado no es el criterio completo de la regla: una vía alternativa puede aprobarla aunque
 * el umbral no se cumpla. Ejemplo: `INS-05.selectedStrikeVsMaxPain` en Covered Call publica `>= Max Pain`, pero con
 * el strike bajo Max Pain la regla aprueba si hay barrera de Call OI. Solo se muestra ✓ cuando el umbral publicado se
 * cumple (la regla aprueba en ese caso); nunca ✗. Hallazgo W-1 del VERIFY independiente.
 * La excepción se limita al operador de la forma con vía alternativa: en Cash-Secured Put la misma métrica publica
 * `<= Max Pain`, que sí es el criterio completo, y conserva su ✗ (re-VERIFY independiente, W-nuevo-1).
 */
const ALTERNATIVE_CRITERIA: ReadonlyMap<string, Comparator> = new Map([['INS-05.selectedStrikeVsMaxPain', '>=']]);

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!/^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Solo fechas ISO 8601 (AAAA-MM-DD…); cualquier otro texto no es comparable como fecha. */
function toTime(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v.trim())) return null;
  const t = Date.parse(v.trim());
  return Number.isNaN(t) ? null : t;
}

function compare(a: number, cmp: Comparator, b: number): boolean {
  switch (cmp) {
    case '>=': return a >= b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '<': return a < b;
    case '=': return a === b;
  }
}

function parseThreshold(e: CoreEvidence): { cmp: Comparator; ref: string | number } | null {
  const th = e.thresholdValue;
  if (typeof th === 'string') {
    const m = /^\s*(>=|<=|==|=|>|<)\s*(\S.*?)\s*$/.exec(th);
    if (m) return { cmp: (m[1] === '==' ? '=' : m[1]) as Comparator, ref: m[2]! };
  }
  const bare = toNumber(th);
  if (bare !== null) {
    // Sin distinguir mayúsculas: `TEC.historyAgeSeconds` y `MC.maximumObservedAgeSeconds` también son antigüedades.
    const metric = e.metric.toLowerCase();
    const rule = DECLARED_DIRECTION.find(([suffix]) => metric.endsWith(suffix.toLowerCase()));
    if (rule) return { cmp: rule[1], ref: bare };
  }
  return null;
}

/**
 * Decide si la métrica cumplió su umbral. Orden: `outcome` explícito en la evidencia (`PASS`/`FAIL` → marca;
 * `UNAVAILABLE`/`NOT_APPLICABLE` → `null` sin deducir) → operador textual (números o fechas ISO) → dirección
 * declarada para umbrales numéricos → `null`. Sin `outcome`, un dato ausente declarado queda sin marca (`[UMB-UI-06]`).
 */
export function evidenceOutcome(e: CoreEvidence): EvidenceOutcome {
  const explicit = e.outcome;
  if (explicit === 'PASS' || explicit === 'FAIL') return explicit;
  if (explicit === 'UNAVAILABLE' || explicit === 'NOT_APPLICABLE') return null;

  const parsed = parseThreshold(e);
  if (!parsed) return null;

  // La referencia debe ser comparable por sí misma (número o fecha ISO); si no, el umbral no es evaluable y ni
  // siquiera un dato ausente se marca (p. ej. `> 0 USD total`).
  const b = toNumber(parsed.ref);
  const tb = b === null ? toTime(parsed.ref) : null;
  if (b === null && tb === null) return null;

  const observed = e.observedValue;
  if (typeof observed === 'string' && MISSING.has(observed.trim().toUpperCase())) return null;

  const alternative = ALTERNATIVE_CRITERIA.get(e.metric) === parsed.cmp;

  let met: boolean | null;
  if (b !== null) {
    const a = toNumber(observed);
    met = a === null ? null : compare(a, parsed.cmp, b);
  } else {
    const ta = toTime(observed);
    met = ta === null ? null : compare(ta, parsed.cmp, tb!);
  }
  if (met === null) return null;
  if (alternative) return met ? 'PASS' : null;
  return met ? 'PASS' : 'FAIL';
}
