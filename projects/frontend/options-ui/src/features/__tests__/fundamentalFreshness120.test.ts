import { describe, it, expect } from 'vitest';
import { ACADEMIC_POLICY_C05 } from '@sixseven/quant-core/cores';
import { ASOF, baseRequest } from './helpers';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { computeConfluence } from '../confluence/confluenceAdapter';
import { CORE_IDS } from '../confluence/confluenceTypes';

/**
 * C05 1.1.0 (frescura de FUNDAMENTAL a 120 días) vista desde la UI. Datos sintéticos: el feed llega SIN política y el
 * proveedor añade ACADEMIC_POLICY_C05.fundamental, como en producción. No cambia la lógica de confluencia.
 */
const DAY_MS = 86_400_000;
const publishedDaysBefore = (days: number) => new Date(Date.parse(ASOF) - days * DAY_MS).toISOString();

function fundamentalFeed(days: number) {
  return {
    fundamentalInput: {
      observedAt: '2026-11-10T20:00:00.000Z',
      publishedAt: publishedDaysBefore(days),
      periodEnd: '2026-06-30',
      source: 'TEST_FIXTURE',
      metrics: { eps: 2.5, revenueGrowthYoY: 0.08, debtToEquity: 1.2, operatingMargin: 0.15, currentRatio: 1.5, quickRatio: 1.1 },
    },
  };
}

describe('C05 en el proveedor de la UI', () => {
  const provider = new LocalCoreEvaluationProvider();
  const evaluate = (days: number) => provider.evaluate(baseRequest({ supplementary: { FUNDAMENTAL: fundamentalFeed(days) } }));

  it('el proveedor aplica la política vigente sin adaptación: 100 días es evaluable y la evidencia registra el nuevo id', async () => {
    const fundamental = (await evaluate(100)).find((r) => r.coreId === 'FUNDAMENTAL')!;
    expect(fundamental.status).toBe('PASS');
    expect(fundamental.evidence.find((e) => e.metric === 'FND-01.policyId')?.observedValue).toBe(ACADEMIC_POLICY_C05.fundamental.id);
    // La versión es compartida por FUNDAMENTAL e INSTITUCIONAL y subió a 1.2.0 con INS-11; la aserción se ancla
    // a la constante para fijar el mecanismo sin romperse en cada subida.
    expect(String(ACADEMIC_POLICY_C05.fundamental.id)).toBe(`SIXSEVEN-C05-ACADEMIC-EXPERIMENTAL/FUNDAMENTAL@${ACADEMIC_POLICY_C05.version}`);
    expect(ACADEMIC_POLICY_C05.version).toBe('1.2.0');
    expect(fundamental.confidence).toBeCloseTo(1 - 100 / 120, 12);
  });

  it('121 días: FUNDAMENTAL UNAVAILABLE por STALE_DATA', async () => {
    const fundamental = (await evaluate(121)).find((r) => r.coreId === 'FUNDAMENTAL')!;
    expect(fundamental.status).toBe('UNAVAILABLE');
    expect(fundamental.evidence.find((e) => e.metric === 'FND-01.issue.publishedAt')?.observedValue).toBe('STALE_DATA');
  });

  it('los demás cores conservan exactamente su resultado con FUNDAMENTAL disponible o no disponible', async () => {
    const available = await evaluate(100);
    const stale = await evaluate(121);
    // La evidencia compartida de trazas D1 incluye la observación fundamental; el veredicto de los cores analíticos independientes no cambia.
    // (ESTRATEGIA_PROPIA depende de FUNDAMENTAL vía EP-10; IA sintetiza los cores analíticos por lo que su síntesis varía).
    const verdicts = (rs: typeof available) => rs.filter((r) => r.coreId !== 'FUNDAMENTAL' && r.coreId !== 'ESTRATEGIA_PROPIA' && r.coreId !== 'IA')
      .map(({ coreId, status, score, confidence, signal }) => ({ coreId, status, score, confidence, signal }));
    expect(verdicts(stale)).toEqual(verdicts(available));
    expect(verdicts(available)).toHaveLength(CORE_IDS.length - 3);
  });
});

describe('C05 y la confluencia (lógica sin cambios)', () => {
  const provider = new LocalCoreEvaluationProvider();
  const summary = async (days: number) =>
    computeConfluence(await provider.evaluate(baseRequest({ supplementary: { FUNDAMENTAL: fundamentalFeed(days) } })), CORE_IDS);

  it('FUNDAMENTAL no disponible queda neutralizado con peso efectivo 0 y no penaliza a los demás', async () => {
    const s = await summary(121);
    const row = s.rows.find((r) => r.coreId === 'FUNDAMENTAL')!;
    expect(row.status).toBe('UNAVAILABLE');
    expect(row.neutralized).toBe(true);
    expect(row.effectiveWeight).toBe(0);
    const evaluable = s.rows.filter((r) => r.effectiveWeight > 0);
    const mean = evaluable.reduce((a, r) => a + r.score * r.effectiveWeight, 0) / evaluable.reduce((a, r) => a + r.effectiveWeight, 0);
    expect(s.state).toBe('EVALUABLE');
    expect(s.confluencePct).toBe(Math.round(mean * 10000) / 100);
  });

  it('FUNDAMENTAL disponible participa con su peso; las filas de los cores que no dependen de él no cambian', async () => {
    const withF = await summary(100);
    const withoutF = await summary(121);
    const row = withF.rows.find((r) => r.coreId === 'FUNDAMENTAL')!;
    expect(row.neutralized).toBe(false);
    expect(row.effectiveWeight).toBeGreaterThan(0);
    // Cores analíticos que no dependen de FUNDAMENTAL (excluye ESTRATEGIA_PROPIA por EP-10 e IA por síntesis de cores)
    const others = (rows: typeof withF.rows) => rows.filter((r) => r.coreId !== 'FUNDAMENTAL' && r.coreId !== 'ESTRATEGIA_PROPIA' && r.coreId !== 'IA');
    expect(others(withoutF.rows)).toEqual(others(withF.rows));
    // FUNDAMENTAL suma una fila evaluable; ESTRATEGIA_PROPIA puede cambiar por su dependencia EP-10.
    const evaluableEp = (x: typeof withF) => (x.rows.find((r) => r.coreId === 'ESTRATEGIA_PROPIA')!.effectiveWeight > 0 ? 1 : 0);
    expect(withF.evaluableCount).toBe(withoutF.evaluableCount + 1 + evaluableEp(withF) - evaluableEp(withoutF));
  });
});
