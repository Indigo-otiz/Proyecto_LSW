import { describe, expect, it } from 'vitest';
import type { CoreEvidence } from '@sixseven/contracts';
import { evidenceOutcome } from '../screener/evidenceOutcome';

const ev = (metric: string, observedValue: number | string, thresholdValue: number | string): CoreEvidence =>
  ({ metric, observedValue, thresholdValue, interpretation: '' });

// [UMB-UI-02] y [UMB-UI-04..07]: un caso por escenario de la spec.
describe('[UMB-UI-02, 04-07] evidenceOutcome', () => {
  it('umbral con operador cumplido', () => {
    expect(evidenceOutcome(ev('FND-03.debtToEquity', 0.8, '<= 1.5'))).toBe('PASS');
    expect(evidenceOutcome(ev('INS-02.openInterest', 500, '>= 100'))).toBe('PASS');
    expect(evidenceOutcome(ev('X.igual', 3, '= 3'))).toBe('PASS');
  });
  it('umbral con operador incumplido', () => {
    expect(evidenceOutcome(ev('FND-03.debtToEquity', 2, '<= 1.5'))).toBe('FAIL');
    expect(evidenceOutcome(ev('FND-02.eps', -1, '> 0'))).toBe('FAIL');
    expect(evidenceOutcome(ev('X.menor', 5, '< 5'))).toBe('FAIL');
  });
  it('acepta valores numéricos como texto', () => {
    expect(evidenceOutcome(ev('X.texto', '0.4', '<= 0.5'))).toBe('PASS');
  });
  it('compara fechas ISO 8601', () => {
    expect(evidenceOutcome(ev('FND-01.asOf', '2026-11-01T00:00:00Z', '<= 2026-11-02T00:00:00Z'))).toBe('PASS');
    expect(evidenceOutcome(ev('FND-01.asOf', '2026-11-03T00:00:00Z', '<= 2026-11-02T00:00:00Z'))).toBe('FAIL');
  });
  it('usa la dirección declarada por la política para umbrales numéricos sin operador', () => {
    expect(evidenceOutcome(ev('MC.probabilityOfProfit', 0.8, 0.7))).toBe('PASS');
    expect(evidenceOutcome(ev('rawScore', 0.6, 0.7))).toBe('FAIL');
    expect(evidenceOutcome(ev('closedCandles', 250, 200))).toBe('PASS');
    expect(evidenceOutcome(ev('freshnessSeconds', 900, 600))).toBe('FAIL');
    expect(evidenceOutcome(ev('MC.spot.ageSeconds', 30, 60))).toBe('PASS');
  });
  it('reconoce las antigüedades con sufijo en mayúscula (VERIFY W-1)', () => {
    expect(evidenceOutcome(ev('TEC.historyAgeSeconds', 100, 86400))).toBe('PASS');
    expect(evidenceOutcome(ev('TEC.quoteAgeSeconds', 900, 600))).toBe('FAIL');
    expect(evidenceOutcome(ev('MC.maximumObservedAgeSeconds', 120, 120))).toBe('PASS');
    expect(evidenceOutcome(ev('TEC.quoteAgeSeconds', 30, 'NOT_PROVIDED'))).toBeNull();
  });
  it('dato ausente con umbral evaluable queda sin marca ([UMB-UI-06])', () => {
    expect(evidenceOutcome(ev('FND-03.debtToEquity', 'NOT_PROVIDED', '<= 1.5'))).toBeNull();
    expect(evidenceOutcome(ev('rawScore', 'NO_DISPONIBLE', 0.7))).toBeNull();
  });
  it('métricas informativas quedan sin marca', () => {
    expect(evidenceOutcome(ev('close', 101.2, 'Última vela elegible'))).toBeNull();
    expect(evidenceOutcome(ev('FND-04.currentRatio', 1.2, 'zone thresholds'))).toBeNull();
    expect(evidenceOutcome(ev('rsi14', 40, '<35 CSP; >65 CC'))).toBeNull();
    expect(evidenceOutcome(ev('sentiment.aggregate', 0.1, 0.05))).toBeNull();
    expect(evidenceOutcome(ev('FND-02.de', 'NOT_PROVIDED', 'EXPLICIT_APPROVED_POLICY_REQUIRED'))).toBeNull();
  });
  it('dato ausente con referencia no comparable queda sin marca (hallado con datos reales: EP-08)', () => {
    expect(evidenceOutcome(ev('EP-08.netPremium', 'NOT_PROVIDED', '> 0 USD total'))).toBeNull();
    expect(evidenceOutcome(ev('EP-04.dte', 'NOT_PROVIDED', '[30,45] calendar UTC days'))).toBeNull();
  });
  it('operador con referencia no comparable queda sin marca', () => {
    expect(evidenceOutcome(ev('X.mixto', 'texto', '<= 1.5'))).toBeNull();
    expect(evidenceOutcome(ev('X.mixto', 3, '<= 2026-11-02T00:00:00Z'))).toBeNull();
  });
  it('entradas de noticias de #154 (news.link.*, news.listed, earnings.provenance) quedan sin marca', () => {
    expect(evidenceOutcome(ev('news.link.1', 'https://example.com/a', '2026-11-20T10:00:00Z'))).toBeNull();
    expect(evidenceOutcome(ev('news.link.2', 'N/A', '2026-11-20T10:00:00Z'))).toBeNull();
    expect(evidenceOutcome(ev('news.listed', 10, 14))).toBeNull();
    expect(evidenceOutcome(ev('earnings.provenance', 'FINNHUB', '2026-11-20T10:00:00Z'))).toBeNull();
  });
  it('criterio alternativo: INS-05 bajo Max Pain no se marca con X; en o sobre Max Pain sí con ✓ (VERIFY independiente W-1)', () => {
    // Escenario INS-05-D del core: spot 90, strike 98, Max Pain 105 y barrera de Call OI → la regla aprueba.
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 98, '>= 105'))).toBeNull();
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 110, '>= 100'))).toBe('PASS');
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 'NOT_PROVIDED', '>= 100'))).toBeNull();
  });
  it('la excepción no alcanza a Cash-Secured Put: ahí `<= Max Pain` es el criterio completo (re-VERIFY W-nuevo-1)', () => {
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 110, '<= 105'))).toBe('FAIL');
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 100, '<= 105'))).toBe('PASS');
    expect(evidenceOutcome(ev('INS-05.selectedStrikeVsMaxPain', 'NOT_PROVIDED', '<= 105'))).toBeNull();
  });
  it('la excepción CC de D/E publica un umbral compuesto y queda sin marca (re-VERIFY S-9)', () => {
    expect(evidenceOutcome(ev('FND-03.debtToEquity', 1.8, '<= 2.5 con margen operativo >= 0.15 y EPS > 0'))).toBeNull();
  });
  it('[UMB-UI-02] respeta un outcome explícito en la evidencia y no deduce si es UNAVAILABLE o NOT_APPLICABLE', () => {
    expect(evidenceOutcome({ ...ev('rsi14', 25, '<35 CSP; >65 CC'), outcome: 'PASS' })).toBe('PASS');
    expect(evidenceOutcome({ ...ev('x', 0.8, '<= 1.5'), outcome: 'FAIL' })).toBe('FAIL');
    expect(evidenceOutcome({ ...ev('x', 9, '<= 1'), outcome: 'PASS' })).toBe('PASS');
    expect(evidenceOutcome({ ...ev('x', 0.8, '<= 1.5'), outcome: 'UNAVAILABLE' })).toBeNull();
    expect(evidenceOutcome({ ...ev('x', 0.8, '<= 1.5'), outcome: 'NOT_APPLICABLE' })).toBeNull();
  });
});

describe('UMB-ED-08 / IND-16 marcas con umbrales editados (v2-umbrales-editables-cores)', () => {
  it('POLICY.userModified y parameters no reciben marca', () => {
    expect(evidenceOutcome(ev('POLICY.userModified', 'adxFavorableMax: 30 (predeterminado 25)', 'Predeterminado del proyecto'))).toBeNull();
    expect(evidenceOutcome(ev('parameters', 'rsiPeriod=14; rsiLower=30', 'Predeterminados D05'))).toBeNull();
  });
  it('rawScore y closedCandles se comparan con los valores efectivos publicados', () => {
    expect(evidenceOutcome(ev('rawScore', 0.6, 0.6))).toBe('PASS');
    expect(evidenceOutcome(ev('rawScore', 0.6, 0.7))).toBe('FAIL');
    expect(evidenceOutcome(ev('closedCandles', 150, 100))).toBe('PASS');
    expect(evidenceOutcome(ev('closedCandles', 150, 250))).toBe('FAIL');
  });
  it('los umbrales RSI y ADX con niveles editados siguen sin marca, como los predeterminados', () => {
    expect(evidenceOutcome(ev('rsi14', 25, '<30 CSP; >70 CC'))).toBeNull();
    expect(evidenceOutcome(ev('adx14', 20, '10..30 favorable; >40 desfavorable'))).toBeNull();
  });
});
