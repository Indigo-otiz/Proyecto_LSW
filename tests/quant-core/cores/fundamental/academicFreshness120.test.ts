import { describe, expect, it } from 'vitest';
import { evaluateFundamental } from '../../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import {
  ACADEMIC_POLICY_C05,
  ACADEMIC_POLICY_C05_ID,
  ACADEMIC_POLICY_C05_VERSION,
} from '../../../../projects/packages/quant-core/src/cores/policies/academicC05.js';
import * as domain from '../../../../projects/packages/quant-core/src/cores/index.js';
import { strategyPropiaCore } from '../../../../projects/packages/quant-core/src/cores/strategyPropia/index.js';
import { fundamentalFixture } from './fixtures.js';
import { fundamentalContext, strategyFixture, value } from '../observations/fixtures.js';

/**
 * C05 1.1.0: frescura de FUNDAMENTAL de 30 a 120 días desde la PUBLICACIÓN. Dobles sintéticos: no validan umbrales
 * financieros ni prueban proveedores reales. Ningún otro parámetro de la política cambia.
 */
const F = ACADEMIC_POLICY_C05.fundamental;
const I = ACADEMIC_POLICY_C05.institucional;
const DAY = 86_400;
const ASOF = '2026-11-07T12:00:00.000Z';
const before = (seconds: number, from = ASOF) => new Date(Date.parse(from) - seconds * 1000).toISOString();
const ev = (dto: { evidence: { metric: string; observedValue: unknown }[] }, metric: string) =>
  dto.evidence.find((e) => e.metric === metric)?.observedValue;
const fund = (input: Record<string, unknown>, policy: Record<string, unknown> = F) =>
  evaluateFundamental(fundamentalFixture({ policy: null, input: { observedAt: before(60), periodEnd: '2026-06-30', ...input, policy: { ...policy } } }));
/** La política 1.0.0 solo difería en este valor; se reconstruye para comparar, sin reintroducirla en el código. */
const POLICY_1_0_0_FRESHNESS = { ...F, maxObservationAgeSeconds: 30 * DAY };

describe('C05 1.1.0 — frontera de 120 días desde la publicación', () => {
  it('el único parámetro de FUNDAMENTAL que cambia es la frescura; INSTITUCIONAL conserva sus valores', () => {
    expect(F.maxObservationAgeSeconds).toBe(120 * DAY);
    expect(F.maxObservationAgeSeconds).toBe(10_368_000);
    expect(F.freshnessBasis).toBe('SOURCE_DATES');
    const { id: _fid, approvalRef: _far, maxObservationAgeSeconds: _fage, ...financial } = F;
    expect(financial).toEqual({ maxDebtToEquity: 2.0, ccMaxDebtToEquity: 3.0, ccMinOperatingMargin: 0.12, minCurrentRatio: 1.0,
      minQuickRatio: 0.8, vetoCurrentRatio: 0.8, vetoQuickRatio: 0.5, ccLiquidityMinOperatingMargin: 0.15, freshnessBasis: 'SOURCE_DATES' });
    const { id: _iid, approvalRef: _iar, ...institutional } = I;
    // Los mínimos de cobertura por métrica se añadieron con la cobertura declarada (INS-09) y el del historial de
    // sesiones con INS-11 en la 1.2.0; el resto de valores institucionales se conserva, que es lo que esta prueba
    // protege. En particular, `maxObservationAgeSeconds` sigue siendo 3 600: lo que cambió en la 1.2.0 es CUÁNDO se
    // aplica (solo con la sesión abierta), no su valor.
    expect(institutional).toEqual({ maxPcrCsp: 1.3, maxPcrOi: 1.3, unusualVolumeThreshold: 2.0, minCallOiConcentrationFraction: 0.25,
      maxObservationAgeSeconds: 3_600, freshnessBasis: 'SOURCE_DATES', minOiCoverageFraction: 0.4, minVolumeCoverageFraction: 0.4,
      minVolumeHistoryCoverageFraction: 0.4 });
  });

  it('PASS exactamente en 120 días y STALE_DATA un segundo después', () => {
    const edge = fund({ publishedAt: before(120 * DAY) });
    expect(edge.status).toBe('PASS');
    expect(ev(edge, 'FND-01.ageSeconds')).toBe(120 * DAY);
    const stale = fund({ publishedAt: before(120 * DAY + 1) });
    expect(stale.status).toBe('UNAVAILABLE');
    expect(ev(stale, 'FND-01.issue.publishedAt')).toBe('STALE_DATA');
    expect(stale.score).toBe(0);
    expect(stale.confidence).toBe(0);
  });

  it('un dato de 100 días era STALE con 1.0.0 (30 días) y es evaluable con 1.1.0', () => {
    const publishedAt = before(100 * DAY);
    expect(fund({ publishedAt }, POLICY_1_0_0_FRESHNESS).status).toBe('UNAVAILABLE');
    expect(fund({ publishedAt }).status).toBe('PASS');
  });
});

describe('C05 1.1.0 — la obtención reciente no sustituye a la publicación', () => {
  it('publicación vieja + obtención reciente: STALE por la publicación', () => {
    const dto = fund({ publishedAt: before(121 * DAY), observedAt: before(60) });
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'FND-01.issue.publishedAt')).toBe('STALE_DATA');
    expect(ev(dto, 'FND-01.ageSeconds')).toBe(121 * DAY);
  });

  it('publicación reciente: la edad se mide desde publishedAt aunque la obtención sea posterior', () => {
    const dto = fund({ publishedAt: before(2 * DAY), observedAt: before(60) });
    expect(dto.status).toBe('PASS');
    expect(ev(dto, 'FND-01.ageSeconds')).toBe(2 * DAY);
    expect(ev(dto, 'FND-01.freshnessBasis')).toBe('SOURCE_DATES');
  });

  it('una obtención antigua no envejece un dato publicado después… porque la publicación no puede ser posterior a la obtención', () => {
    const dto = fund({ publishedAt: before(DAY), observedAt: before(2 * DAY) });
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'FND-01.issue.publishedAt')).toBe('INVALID_DATA');
  });
});

describe('C05 1.1.0 — publicación ausente, inválida o posterior al corte', () => {
  it.each([
    ['ausente', undefined, 'MISSING_DATA'],
    ['texto que no es instante', 'no-es-una-fecha', 'INVALID_DATA'],
    ['sin zona horaria', '2026-10-01T00:00:00', 'INVALID_DATA'],
    ['posterior al corte asOf', '2026-11-08T00:00:00.000Z', 'INVALID_DATA'],
  ])('publishedAt %s → UNAVAILABLE (%s)', (_label, publishedAt, code) => {
    const dto = fund({ publishedAt, observedAt: before(60) });
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'FND-01.issue.publishedAt')).toBe(code);
    expect(dto.signal).toBe('NONE');
  });
});

describe('C05 1.1.0 — confidence = 1 − edad / 120 días', () => {
  it.each([
    [18, 1 - 18 / 120, 0.4],
    [30, 1 - 30 / 120, 0],
    [60, 0.5, null],
    [100, 1 - 100 / 120, null],
    [120, 0, null],
  ])('%i días → %f (con 1.0.0: %s; null = STALE)', (days, expected, legacyConfidence) => {
    const dto = fund({ publishedAt: before(days * DAY) });
    expect(dto.status).toBe('PASS');
    expect(dto.confidence).toBeCloseTo(expected, 12);
    const legacy = fund({ publishedAt: before(days * DAY) }, POLICY_1_0_0_FRESHNESS);
    if (legacyConfidence === null) expect(legacy.status).toBe('UNAVAILABLE');
    else expect(legacy.confidence).toBeCloseTo(legacyConfidence, 12);
  });

  it('el score no depende de la frescura: un PASS limpio vale 1 a cualquier edad válida', () => {
    for (const days of [1, 18, 60, 119]) expect(fund({ publishedAt: before(days * DAY) }).score).toBe(1);
  });
});

describe('C05 1.1.0 — eligibleToOwn de CSP y su dependencia EP-10', () => {
  const age = 345600;
  const cut = '2026-10-26T21:00:00.000Z';
  const withPublication = (publishedAt: string) => {
    const c = fundamentalContext();
    c.fundamentalInput!.publishedAt = publishedAt;
    return c;
  };
  const strategy = (fundamental: unknown) => {
    const s = strategyFixture();
    return strategyPropiaCore.evaluate({ ...s, strategyInput: { ...s.strategyInput, fundamental } });
  };

  it('publicación de 100 días: elegible y la estrategia CSP pasa EP-10', async () => {
    const p = await domain.observeFundamentalEligibility(withPublication(before(100 * DAY, cut)), age);
    expect(value(p.observation)).toMatchObject({ eligibleToOwn: true, policyId: F.id });
    const r = strategy(p.observation);
    expect(r.status).toBe('PASS');
    expect(r.evidence.find((e) => e.metric === 'EP-10.eligibleToOwn')?.interpretation).toBe('PASS');
  });

  it('publicación de 121 días: STALE_DATA y EP-10 queda UNAVAILABLE (nunca FAIL)', async () => {
    const p = await domain.observeFundamentalEligibility(withPublication(before(121 * DAY, cut)), age);
    expect(p.observation).toMatchObject({ availability: 'UNAVAILABLE', reason: { code: 'STALE_DATA' } });
    const r = strategy(p.observation);
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.evidence.find((e) => e.metric === 'EP-10.eligibleToOwn')?.interpretation).toBe('UNAVAILABLE');
  });

  it('las reglas financieras no cambian: D/E 2.4 en CSP sigue sin excepción → no elegible y CSP FAIL', async () => {
    const c = withPublication(before(100 * DAY, cut));
    Object.assign(c.fundamentalInput!.metrics as object, { debtToEquity: 2.4 });
    const p = await domain.observeFundamentalEligibility(c, age);
    expect(value(p.observation).eligibleToOwn).toBe(false);
    expect(strategy(p.observation).status).toBe('FAIL');
  });
});

describe('C05 — compatibilidad de la versión compartida', () => {
  it('ambos identificadores llevan la versión compartida vigente; el mecanismo de versionado no cambia', () => {
    // La versión es compartida: subió a 1.2.0 con el mínimo de cobertura del historial de INSTITUCIONAL
    // (`v2-institucional-disponibilidad-veredicto`), aunque ningún parámetro de FUNDAMENTAL cambiara, igual que
    // en 1.1.0 ocurrió al revés. Las aserciones se anclan a la constante para que el mecanismo quede fijado
    // sin volver a romperse en cada subida de versión.
    expect(ACADEMIC_POLICY_C05_VERSION).toBe('1.2.0');
    expect(ACADEMIC_POLICY_C05.version).toBe(ACADEMIC_POLICY_C05_VERSION);
    expect(F.id).toBe(`${ACADEMIC_POLICY_C05_ID}/FUNDAMENTAL@${ACADEMIC_POLICY_C05_VERSION}`);
    expect(I.id).toBe(`${ACADEMIC_POLICY_C05_ID}/INSTITUCIONAL@${ACADEMIC_POLICY_C05_VERSION}`);
    expect(F.approvalRef).toBe(ACADEMIC_POLICY_C05.approvalRef);
    expect(I.approvalRef).toBe(ACADEMIC_POLICY_C05.approvalRef);
  });

  it('los consumidores existentes reciben la política sin adaptación: la evidencia registra el nuevo id', () => {
    const dto = fund({ publishedAt: before(10 * DAY) });
    expect(ev(dto, 'FND-01.policyId')).toBe(F.id);
    expect(ev(dto, 'FND-01.approvalRef')).toBe(F.approvalRef);
    expect(String(ev(dto, 'FND-01.ageSeconds'))).toBe(String(10 * DAY));
  });

  it('las exportaciones públicas no cambian de nombre', () => {
    expect(Object.keys(domain)).toEqual(expect.arrayContaining(['ACADEMIC_POLICY_C05', 'ACADEMIC_POLICY_C05_ID', 'ACADEMIC_POLICY_C05_VERSION']));
    expect(domain.ACADEMIC_POLICY_C05).toBe(ACADEMIC_POLICY_C05);
  });
});

/**
 * Comparación reproducible 30/90/120/140 días. Fixtures identificados: calendarios SINTÉTICOS de una empresa con año fiscal
 * natural que presenta EXACTAMENTE en el plazo de la SEC (el peor caso en plazo), con la regla de día hábil siguiente:
 *  - LAF-DEADLINE-2026 (large accelerated filer: 10-K a 60 días, 10-Q a 40 días).
 *  - NAF-DEADLINE-2026 (non-accelerated filer: 10-K a 90 días, 10-Q a 45 días; 14-nov-2026 cae en sábado → 16-nov).
 * Evaluación diaria a las 21:00 UTC durante un ciclo completo, con publishedAt = último filing a medianoche UTC (como el feed).
 * NO cambia el valor aprobado (120 días); los resultados se reportan para decidir aparte.
 */
const CALENDARS = {
  'LAF-DEADLINE-2026': ['2026-03-02', '2026-05-11', '2026-08-10', '2026-11-09', '2027-03-01'],
  'NAF-DEADLINE-2026': ['2026-03-31', '2026-05-15', '2026-08-14', '2026-11-16', '2027-03-31'],
} as const;

function coverage(filings: readonly string[], limitDays: number) {
  const start = Date.parse(`${filings[0]}T21:00:00.000Z`);
  const end = Date.parse(`${filings.at(-1)}T00:00:00.000Z`);
  let days = 0, evaluable = 0;
  for (let t = start; t < end; t += DAY * 1000) {
    const asOf = new Date(t).toISOString();
    const publishedAt = `${filings.filter((f) => Date.parse(`${f}T00:00:00.000Z`) <= t).at(-1)}T00:00:00.000Z`;
    const dto = evaluateFundamental(fundamentalFixture({ policy: null, context: { asOf, evaluatedAt: asOf },
      input: { observedAt: asOf, publishedAt, policy: { ...F, maxObservationAgeSeconds: limitDays * DAY } } }));
    days += 1;
    if (dto.status !== 'UNAVAILABLE') evaluable += 1;
  }
  return { days, evaluable, stale: days - evaluable };
}

describe('C05 — comparación reproducible de límites de frescura (30/90/120/140 días)', () => {
  it.each([
    ['LAF-DEADLINE-2026', 30, 364, 120],
    ['LAF-DEADLINE-2026', 90, 364, 340],
    ['LAF-DEADLINE-2026', 120, 364, 364],
    ['LAF-DEADLINE-2026', 140, 364, 364],
    ['NAF-DEADLINE-2026', 30, 365, 120],
    ['NAF-DEADLINE-2026', 90, 365, 315],
    ['NAF-DEADLINE-2026', 120, 365, 350],
    ['NAF-DEADLINE-2026', 140, 365, 365],
  ] as const)('%s con %i días: %i días evaluados, %i evaluables', (calendar, limit, days, evaluable) => {
    expect(coverage(CALENDARS[calendar], limit)).toEqual({ days, evaluable, stale: days - evaluable });
  });
});
