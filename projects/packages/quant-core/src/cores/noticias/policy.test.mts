import { describe, expect, it } from 'vitest';
import { completeness, decide, type PolicyInput } from './policy.js';

function input(partial: Partial<PolicyInput> = {}): PolicyInput {
  return {
    strategy: 'CASH_SECURED_PUT',
    earnings: 'CLEAR',
    sourcesOk: 2,
    sourcesConsulted: 2,
    dataAgeSeconds: 60,
    freshnessLimitSeconds: 3600,
    uniqueArticles: 5,
    sentiment: 0.4,
    ...partial,
  };
}

describe('NWS-07 prioridad de reglas D06', () => {
  it('earnings no certificable gana sobre todo lo demás', () => {
    const d = decide(input({ earnings: 'UNCERTIFIABLE', sourcesOk: 0, dataAgeSeconds: 1e9, sentiment: -1 }));
    expect(d).toMatchObject({ rule: 'EARNINGS_UNCERTIFIABLE', status: 'UNAVAILABLE', signal: 'NONE', score: 0, confidence: 0 });
  });
  it('NWS-07-A earnings en ventana veta aunque el sentimiento sea +0.9', () => {
    const d = decide(input({ earnings: 'IN_WINDOW', sentiment: 0.9 }));
    expect(d).toMatchObject({ rule: 'EARNINGS_IN_WINDOW', status: 'FAIL', signal: 'HOLD', score: 0, confidence: 0.5 });
  });
  it('el veto por earnings va antes que fuentes caídas y datos vencidos', () => {
    expect(decide(input({ earnings: 'IN_WINDOW', sourcesOk: 0, dataAgeSeconds: 1e9 })).rule).toBe('EARNINGS_IN_WINDOW');
  });
  it('todas las fuentes caídas → UNAVAILABLE', () => {
    expect(decide(input({ sourcesOk: 0, uniqueArticles: 0 }))).toMatchObject({ rule: 'ALL_SOURCES_UNAVAILABLE', status: 'UNAVAILABLE', score: 0 });
  });
  it('frescura: igualdad aceptada, exceso degrada', () => {
    expect(decide(input({ dataAgeSeconds: 3600 })).status).toBe('PASS');
    expect(decide(input({ dataAgeSeconds: 3600.001 }))).toMatchObject({ rule: 'STALE_DATA', status: 'DEGRADED', signal: 'NONE', score: 0, confidence: 0 });
  });
  it('NWS-07-B umbral exacto −0.20 pasa con score 0.40', () => {
    const d = decide(input({ sentiment: -0.2 }));
    expect(d).toMatchObject({ status: 'PASS', signal: 'SELL' });
    expect(d.score).toBeCloseTo(0.4, 12);
    expect(decide(input({ sentiment: -0.2000001 })).status).toBe('FAIL');
  });
  it('NWS-07-C sin artículos → PASS, score 0.5 y confidence 0', () => {
    expect(decide(input({ uniqueArticles: 0, sentiment: 0 }))).toMatchObject({ status: 'PASS', signal: 'SELL', score: 0.5, confidence: 0 });
  });
  it('sentimiento negativo → FAIL/HOLD con score (S+1)/2', () => {
    expect(decide(input({ sentiment: -0.6 }))).toMatchObject({ rule: 'SENTIMENT_FAIL', status: 'FAIL', signal: 'HOLD', score: 0.2 });
  });
  it('las mismas reglas aplican a ambas estrategias', () => {
    for (const strategy of ['COVERED_CALL', 'CASH_SECURED_PUT'] as const) {
      expect(decide(input({ strategy, sentiment: -0.2 })).status).toBe('PASS');
      expect(decide(input({ strategy, earnings: 'IN_WINDOW' })).status).toBe('FAIL');
    }
  });
});

describe('NWS-09 confidence y advertencia CC', () => {
  it('NWS-09-A completitud: 5 artículos y 1 de 2 fuentes → 0.25', () => {
    expect(completeness(5, 1, 2)).toBe(0.25);
    expect(decide(input({ uniqueArticles: 5, sourcesOk: 1 })).confidence).toBe(0.25);
  });
  it('se satura en 10 artículos', () => {
    expect(completeness(0, 2, 2)).toBe(0);
    expect(completeness(1, 2, 2)).toBe(0.1);
    expect(completeness(10, 2, 2)).toBe(1);
    expect(completeness(11, 2, 2)).toBe(1);
  });
  it('NWS-09-B advertencia CC solo por encima de +0.60 y solo en Covered Call', () => {
    expect(decide(input({ strategy: 'COVERED_CALL', sentiment: 0.61 })).ccAssignmentWarning).toBe(true);
    expect(decide(input({ strategy: 'COVERED_CALL', sentiment: 0.6 })).ccAssignmentWarning).toBe(false);
    expect(decide(input({ strategy: 'CASH_SECURED_PUT', sentiment: 0.9 })).ccAssignmentWarning).toBe(false);
    expect(decide(input({ strategy: 'COVERED_CALL', sentiment: 0.9 })).status).toBe('PASS');
  });
});
