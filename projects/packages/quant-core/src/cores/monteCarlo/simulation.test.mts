import { describe, expect, it } from 'vitest';
import { MonteCarloNumericError } from './numeric.js';
import { simulateTerminalPrices } from './simulation.js';

const base = { spot: 100, sigma: 0.25, drift: 0.03, horizonMs: 30 * 86400000, seed: 42 };
describe('MC-05/10 trayectorias GBM', () => {
  it('produce10000 terminales y malla uniforme ceil en orden reproducible', () => {
    const actual = simulateTerminalPrices({ ...base, horizonMs: 1.5 * 86400000 });
    expect(actual.steps).toBe(2);
    expect(actual.pathCount).toBe(10000);
    expect(actual.terminalPrices).toHaveLength(10000);
    expect(actual.timeToExpiryYears).toBe(1.5 / 365);
    expect(actual.terminalPrices.every(x => x > 0 && Number.isFinite(x))).toBe(true);
    expect(actual).toEqual(simulateTerminalPrices({ ...base, horizonMs: 1.5 * 86400000 }));
  });
  it('T0 no introduce redondeo del log ni consume parámetros de difusión', () => {
    const actual = simulateTerminalPrices({ ...base, spot: 0.1, sigma: 1e300, horizonMs: 0 });
    expect(actual.steps).toBe(0);
    expect(new Set(actual.terminalPrices)).toEqual(new Set([0.1]));
  });
  it.each([-0.03, 0, 0.03])('sigma0 usa drift aritmético%s', drift => {
    const actual = simulateTerminalPrices({ ...base, sigma: 0, drift });
    expect(new Set(actual.terminalPrices).size).toBe(1);
    expect(actual.terminalPrices[0]).toBeCloseTo(100 * Math.exp(drift * 30 / 365), 11);
  });
  it.each([0.1, 99, 100])('sigma0/drift0 conserva spot%s exactamente, incluido equilibrio', spot => {
    const actual = simulateTerminalPrices({ ...base, spot, sigma: 0, drift: 0 });
    expect(new Set(actual.terminalPrices)).toEqual(new Set([spot]));
  });
  it('spot0 es absorbente incluso con parámetros de crecimiento extremos', () => {
    expect(new Set(simulateTerminalPrices({ ...base, spot: 0, sigma: 1e300 }).terminalPrices))
      .toEqual(new Set([0]));
  });
  it.each([1e300, -1e300])('drift%s produce fallo íntegro, no caminos sustituidos', drift => {
    expect(() => simulateTerminalPrices({ ...base, drift })).toThrow(MonteCarloNumericError);
  });
  it('detecta sigmaSquared no representable', () => {
    expect(() => simulateTerminalPrices({ ...base, sigma: 1e300 })).toThrow(MonteCarloNumericError);
  });
  it('acepta horizonte máximo y no altera datos congelados', () => {
    const input = Object.freeze({ ...base, sigma: 0, horizonMs: 366 * 86400000 });
    expect(simulateTerminalPrices(input).steps).toBe(366);
  });
});
