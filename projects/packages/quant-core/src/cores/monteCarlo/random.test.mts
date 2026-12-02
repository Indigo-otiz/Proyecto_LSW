import { describe, expect, it } from 'vitest';
import { createNormalGenerator, createUniformGenerator } from './random.js';

describe('MC-06 secuencia local versionada', () => {
  it('reproduce el vector entero independiente BigInt fijado en D6', () => {
    const uniform = createUniformGenerator(1);
    const reference = [48271, 182605794, 1291394886, 1914720637, 2078669041];
    expect(reference.map(() => uniform() * 2147483647)).toEqual(reference);
  });
  it.each([1, 42, 2147483646])('uniformes están en intervalo abierto para seed%s', seed => {
    const uniform = createUniformGenerator(seed);
    for (let i = 0; i < 10000; i++) {
      const value = uniform();
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThan(1);
    }
  });
  it.each([0, -1, 1.2, NaN, Infinity, 2147483647])('no remapea seed%s', seed => {
    expect(() => createNormalGenerator(seed)).toThrow(RangeError);
  });
  it('normales coinciden con transformación polar de los uniformes de referencia', () => {
    const normal = createNormalGenerator(1);
    // Independent constants for the first pair, calculated from the fixed integer vector.
    const radius = Math.sqrt(-2 * Math.log(48271 / 2147483647));
    const angle = 2 * Math.PI * 182605794 / 2147483647;
    expect(normal()).toBeCloseTo(radius * Math.cos(angle), 12);
    expect(normal()).toBeCloseTo(radius * Math.sin(angle), 12);
    expect(Number.isFinite(normal())).toBe(true);
  });
  it('la cache de A no se comparte con B', () => {
    const first = createNormalGenerator(42);
    const a1 = first();
    const other = createNormalGenerator(1);
    other(); other(); other();
    const a2 = first();
    const repeated = createNormalGenerator(42);
    expect([repeated(), repeated()]).toEqual([a1, a2]);
  });
});
