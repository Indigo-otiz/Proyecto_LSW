import { describe, expect, it } from 'vitest';
import { CoreResultDTOSchema } from '@sixseven/contracts';
import { institucionalCore, evaluateInstitucional } from '../../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { CoreRegistry, coreRegistry } from '../../../../projects/packages/quant-core/src/cores/coreRegistry.js';
import { institutionalFixture } from './fixtures.js';

const scenarios = {
  'CSP PASS': institutionalFixture(),
  'CC PASS': institutionalFixture({ strategy: 'COVERED_CALL', market: { selectedStrike: 110 } }),
  'CSP FAIL (strike above Max Pain)': institutionalFixture({ market: { selectedStrike: 105 } }),
  'CC FAIL (no barrier)': institutionalFixture({ strategy: 'COVERED_CALL', market: { spotPrice: 90, selectedStrike: 95 } }),
  'UNAVAILABLE (no policy)': institutionalFixture({ policy: null }),
  'UNAVAILABLE (short chain)': institutionalFixture({ market: { strikes: [] } }),
  'UNAVAILABLE (0/0 volume)': institutionalFixture({ market: { callVolume: 0, putVolume: 0, currentTotalVolume: 0 } }),
  'UNAVAILABLE (stale)': institutionalFixture({ policy: { maxObservationAgeSeconds: 1 } }),
  'UNAVAILABLE (chain without OI)': institutionalFixture({
    market: { strikes: [90, 100, 110].map(strike => ({ strike, callOi: 0, putOi: 0 })) },
  }),
};

describe('C05-01 institutional DTO and plugin', () => {
  it.each(Object.entries(scenarios))('C05-01-A %s satisfies CoreResultDTOSchema strictly', (_name, context) => {
    const dto = evaluateInstitucional(context);
    expect(CoreResultDTOSchema.safeParse(dto).success).toBe(true);
    expect(dto.coreId).toBe('INSTITUCIONAL');
    expect(dto.score).toBeGreaterThanOrEqual(0);
    expect(dto.score).toBeLessThanOrEqual(1);
    expect(dto.confidence).toBeGreaterThanOrEqual(0);
    expect(dto.confidence).toBeLessThanOrEqual(1);
    expect(['PASS', 'FAIL', 'UNAVAILABLE']).toContain(dto.status);
    expect(Object.keys(dto).sort()).toEqual(Object.keys(CoreResultDTOSchema.shape).sort());
  });

  it('C05-01-A statuses, signals and score bands follow the design semantics', () => {
    expect(evaluateInstitucional(scenarios['CSP PASS'])).toMatchObject({ status: 'PASS', signal: 'BUY', score: 1 });
    expect(evaluateInstitucional(scenarios['CC PASS'])).toMatchObject({ status: 'PASS', signal: 'BUY' });
    for (const name of ['CSP FAIL (strike above Max Pain)', 'CC FAIL (no barrier)'] as const) {
      const dto = evaluateInstitucional(scenarios[name]);
      expect(dto.status, name).toBe('FAIL');
      expect(dto.signal).toBe('NONE');
      expect(dto.score).toBeGreaterThanOrEqual(0);
      expect(dto.score).toBeLessThanOrEqual(0.49);
    }
    for (const [name, context] of Object.entries(scenarios).filter(([key]) => key.startsWith('UNAVAILABLE'))) {
      expect(evaluateInstitucional(context), name).toMatchObject({ status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
    }
  });

  it('C05-01-A UNAVAILABLE dominates a known FAIL', () => {
    // La precedencia se comprueba con una métrica que la estrategia SÍ requiere (el PCR de volumen de INS-05).
    // Antes se usaba la ausencia del umbral de INS-04, que con INS-12 ya no decide el estado global: la alerta es
    // analítica y no bloquea. El caso que esta prueba protege —UNAVAILABLE gana a FAIL— no cambia.
    const dto = evaluateInstitucional(institutionalFixture({ policy: { maxPcrCsp: undefined }, market: { selectedStrike: 105 } }));
    expect(dto.status).toBe('UNAVAILABLE');
  });

  it('INS-12 la alerta analítica de INS-04 NO decide el estado global, pero una métrica requerida sí', () => {
    // Mismo snapshot, dos ausencias distintas: la de INS-04 conserva el veredicto, la de INS-05 lo bloquea.
    const sinAlerta = evaluateInstitucional(institutionalFixture({ policy: { unusualVolumeThreshold: undefined } }));
    expect(sinAlerta.status).not.toBe('UNAVAILABLE');
    const sinRequerida = evaluateInstitucional(institutionalFixture({ policy: { maxPcrCsp: undefined } }));
    expect(sinRequerida.status).toBe('UNAVAILABLE');
  });

  it('C05-01-A is deterministic, order-independent and does not mutate its input', () => {
    const context = institutionalFixture();
    const snapshot = JSON.stringify(context);
    const first = evaluateInstitucional(context);
    expect(evaluateInstitucional(context)).toEqual(first);
    expect(JSON.stringify(context)).toBe(snapshot);
  });

  it('C05-01-A records Max Pain in evidence and declares the mandatory limitations', () => {
    const dto = evaluateInstitucional(scenarios['CSP PASS']);
    expect(dto.evidence.find(e => e.metric === 'INS-03.maxPainStrike')?.observedValue).toBe(100);
    expect(dto.limitations.some(l => l.includes('flujos institucionales privados'))).toBe(true);
    expect(dto.limitations.some(l => l.includes('aproximación teórica de liquidación'))).toBe(true);
    expect(dto.limitations.some(l => l.includes('Probabilidad de Beneficio'))).toBe(true);
    expect(dto.limitations.some(l => l.includes('dark pool'))).toBe(true);
  });

  it('C05-01-A confidence reflects observation freshness within [0, 1]', () => {
    const fresh = evaluateInstitucional(institutionalFixture({ input: { observedAt: '2026-11-07T12:00:00.000Z' } }));
    const aging = evaluateInstitucional(institutionalFixture());
    expect(fresh.confidence).toBe(1);
    expect(aging.confidence).toBeGreaterThan(0);
    expect(aging.confidence).toBeLessThan(1);
  });

  it('C05-01-A declara el límite de frescura por captura aunque el mercado esté cerrado', () => {
    const dto = evaluateInstitucional(institutionalFixture({ policy: { maxObservationAgeSeconds: 3599 } }));

    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.find(e => e.metric === 'INS-01.issue.observedAt')?.observedValue).toBe('STALE_DATA');
    expect(dto.evidence.find(e => e.metric === 'INS-01.ageSeconds')).toMatchObject({
      observedValue: 3600,
      thresholdValue: '<= 3599',
      interpretation: 'Antigüedad de la captura al corte asOf',
    });
    expect(dto.evidence.find(e => e.metric === 'INS-13.marketState')).toMatchObject({
      observedValue: 'CLOSED',
      interpretation: 'Sesión regular cerrada en el corte',
    });
  });

  it('INS-14-E declara la sesión anterior del volumen también con cobertura insuficiente', () => {
    const dto = evaluateInstitucional(institutionalFixture({
      policy: { freshnessBasis: 'SOURCE_DATES' },
      market: {
        quoteAsOf: '2026-11-06T20:55:00.000Z',
        openInterestDate: '2026-11-06',
        volumeCoverage: { publishedContracts: 2, totalContracts: 6, sessionDate: '2026-11-05' },
      },
    }));

    expect(dto.status).toBe('UNAVAILABLE');
    expect(dto.evidence.find(e => e.metric === 'PCR_VOLUME.coverage')?.observedValue).toBe('2/6');
    expect(dto.limitations.join(' ')).toContain('procede de la sesión 2026-11-05, anterior a la sesión de referencia 2026-11-06');
  });

  it('C05-01-B institucionalCore is an immutable CorePlugin with id INSTITUCIONAL', () => {
    expect(institucionalCore.id).toBe('INSTITUCIONAL');
    expect(institucionalCore.name).toBe('Flujo Institucional de Opciones');
    expect(institucionalCore.version).toBe('1.0.0');
    expect(Object.isFrozen(institucionalCore)).toBe(true);
    expect(() => {
      (institucionalCore as { id: string }).id = 'OTHER';
    }).toThrow();
    expect(institucionalCore.evaluate(scenarios['CSP PASS'])).toEqual(evaluateInstitucional(scenarios['CSP PASS']));
  });

  it('C05-01-B importing the plugin does not register it in coreRegistry', () => {
    expect(coreRegistry.has('INSTITUCIONAL')).toBe(false);
    const registry = new CoreRegistry();
    registry.register(institucionalCore);
    expect(registry.get('INSTITUCIONAL')).toBe(institucionalCore);
  });

  it('[COR-05]-A/B/I/J conserva outcome en RuleChecks (incluido INS-05 CC con barrera) y lo omite en informativas', () => {
    const cspPass = evaluateInstitucional(scenarios['CSP PASS']);
    expect(cspPass.evidence.find(e => e.metric === 'INS-05.selectedStrikeVsMaxPain')?.outcome).toBe('PASS');
    expect(cspPass.evidence.find(e => e.metric === 'INS-05.pcrVolume')?.outcome).toBe('PASS');
    expect(cspPass.evidence.find(e => e.metric === 'INS-04.unusualVolumeRatio')?.outcome).toBe('PASS');
    expect(cspPass.evidence.find(e => e.metric === 'PCR_OPEN_INTEREST')?.outcome).toBe('NOT_APPLICABLE');
    for (const metric of ['INS-01.asOf', 'INS-01.source', 'INS-03.maxPainStrike', 'INS-08.oiCoverage', 'INS-12.completeness']) {
      const entry = cspPass.evidence.find(e => e.metric === metric);
      expect(entry, metric).toBeDefined();
      expect('outcome' in entry!, metric).toBe(false);
    }

    // [COR-05]-B: CC bajo Max Pain con barrera de Call OI suficiente -> PASS
    const ccBarrier = evaluateInstitucional(institutionalFixture({
      strategy: 'COVERED_CALL',
      market: {
        spotPrice: 90,
        selectedStrike: 98,
        callOpenInterest: 10000,
        putOpenInterest: 10000,
        strikes: [
          { strike: 95, callOi: 3000, putOi: 0 },
          { strike: 105, callOi: 0, putOi: 5000 },
          { strike: 115, callOi: 0, putOi: 5000 },
        ],
      },
    }));
    expect(ccBarrier.status).toBe('PASS');
    expect(ccBarrier.evidence.find(e => e.metric === 'INS-05.selectedStrikeVsMaxPain')?.outcome).toBe('PASS');
    expect(ccBarrier.evidence.find(e => e.metric === 'INS-05.callOiBarrierConcentration')?.outcome).toBe('NOT_APPLICABLE');

    // CC bajo Max Pain sin barrera -> FAIL
    const ccNoBarrier = evaluateInstitucional(scenarios['CC FAIL (no barrier)']);
    expect(ccNoBarrier.evidence.find(e => e.metric === 'INS-05.selectedStrikeVsMaxPain')?.outcome).toBe('FAIL');

    // CSP sobre Max Pain -> FAIL
    const cspFail = evaluateInstitucional(scenarios['CSP FAIL (strike above Max Pain)']);
    expect(cspFail.evidence.find(e => e.metric === 'INS-05.selectedStrikeVsMaxPain')?.outcome).toBe('FAIL');

    // [COR-05]-J: umbral editado más estricto en maxPcrCsp (0.8 < 0.9) cambia INS-05.pcrVolume a FAIL
    const edited = evaluateInstitucional(institutionalFixture({ policy: { maxPcrCsp: 0.8 } }));
    expect(edited.evidence.find(e => e.metric === 'INS-05.pcrVolume')?.outcome).toBe('FAIL');
  });
});
