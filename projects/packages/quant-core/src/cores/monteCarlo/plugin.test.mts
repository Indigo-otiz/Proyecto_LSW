import { CoreResultDTOSchema, type CoreEvaluationContext } from '@sixseven/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreRegistry, coreRegistry } from '../coreRegistry.js';
import type { CorePlugin } from '../types.js';
import { fixture, deepFreeze } from './fixtures.mjs';

afterEach(() => vi.unstubAllGlobals());
describe('MC-01/06/14 plugin local', () => {
  it('importar no autorregistra ni modifica el registro central', async () => {
    const before = coreRegistry.getAll();
    const module = await import('./index.js');
    const plugin: CorePlugin<CoreEvaluationContext> = module.monteCarloPlugin;
    expect(plugin.id).toBe('MONTE_CARLO');
    expect(coreRegistry.getAll()).toEqual(before);
    const local = new CoreRegistry();
    local.register(plugin);
    expect(local.get('MONTE_CARLO')).toBe(plugin);
    expect(CoreResultDTOSchema.safeParse(await plugin.evaluate(fixture())).success).toBe(true);
    expect(coreRegistry.getAll()).toEqual(before);
  });
  it('entrada congelada, sin reloj/red/aleatoriedad, aislamiento A/B/A', async () => {
    const { monteCarloPlugin, evaluateMonteCarloDetailed } = await import('./index.js');
    const input = deepFreeze(fixture());
    const original = JSON.stringify(input);
    const now = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('Clock forbidden'); });
    const random = vi.spyOn(Math, 'random').mockImplementation(() => { throw new Error('RNG forbidden'); });
    vi.stubGlobal('fetch', () => { throw new Error('Network forbidden'); });
    try {
      const first = await monteCarloPlugin.evaluate(input);
      const other = fixture();
      other.monteCarloInput.seed = 1;
      await monteCarloPlugin.evaluate(other);
      expect(await monteCarloPlugin.evaluate(input)).toEqual(first);
      expect(evaluateMonteCarloDetailed(input).coreResult).toEqual(first);
      expect(JSON.stringify(input)).toBe(original);
    } finally { now.mockRestore(); random.mockRestore(); }
  });
});
