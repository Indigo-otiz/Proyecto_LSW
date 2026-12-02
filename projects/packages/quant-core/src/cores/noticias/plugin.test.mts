import { CoreResultDTOSchema } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { CoreRegistry, coreRegistry } from '../coreRegistry.js';
import { evaluateNoticias, noticiasPlugin, NOTICIAS_VERSION } from './index.js';
import { baseContext } from './fixtures.mjs';

describe('NWS-11 plugin', () => {
  it('NWS-11-B importar el index no registra el plugin en el singleton', () => {
    expect(coreRegistry.get('NOTICIAS')).toBeUndefined();
  });
  it('implementa CorePlugin y delega en el evaluador', () => {
    expect(noticiasPlugin).toMatchObject({ id: 'NOTICIAS', version: NOTICIAS_VERSION });
    expect(noticiasPlugin.evaluate).toBe(evaluateNoticias);
  });
  it('se registra y evalúa en una instancia aislada para CC y CSP', async () => {
    const registry = new CoreRegistry();
    registry.register(noticiasPlugin);
    const plugin = registry.get('NOTICIAS');
    expect(plugin).toBe(noticiasPlugin);
    for (const strategy of ['COVERED_CALL', 'CASH_SECURED_PUT'] as const) {
      const dto = await plugin!.evaluate(baseContext({ strategy }) as never);
      expect(CoreResultDTOSchema.parse(dto).strategy).toBe(strategy);
    }
    expect(coreRegistry.get('NOTICIAS')).toBeUndefined();
  });
});
