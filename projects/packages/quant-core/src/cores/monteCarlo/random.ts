export const MONTE_CARLO_ALGORITHM = 'GBM_IV_PM48271_BOX_MULLER_V1';

/** Park–Miller 48271: all integer products are exactly representable as doubles. */
export function createUniformGenerator(seed: number): () => number {
  if (!Number.isInteger(seed) || seed < 1 || seed > 2_147_483_646) {
    throw new RangeError('Invalid Monte Carlo seed');
  }
  let state = seed;
  return () => {
    state = (48_271 * state) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** The sine normal is retained across calls, including across path boundaries. */
export function createNormalGenerator(seed: number): () => number {
  const uniform = createUniformGenerator(seed);
  let spare: number | undefined;
  return () => {
    if (spare !== undefined) {
      const value = spare;
      spare = undefined;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(uniform()));
    const angle = 2 * Math.PI * uniform();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}
