import { afterEach, it, expect, vi } from 'vitest';
import { WebullSandboxService } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullSandboxService.js';
afterEach(() => vi.unstubAllGlobals());
it.each(['SYNTHETIC_KEY','demo-key','1009819148593139712'])('market access never verifies account or invents cash (%s)', async key => {
 const fetchFn = vi.fn(async (..._args: any[]) => new Response('{}', { status: 200 })); vi.stubGlobal('fetch', fetchFn);
 await expect(WebullSandboxService.getInstance().detectAccount(key, 'SYNTHETIC_SECRET')).rejects.toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
 expect(fetchFn).toHaveBeenCalledTimes(1);
 expect(String(fetchFn.mock.calls[0]?.[0])).toContain('/trading/accounts/list');
});
it('missing keys fail closed', async () => {
 await expect(WebullSandboxService.getInstance().detectAccount('', '')).rejects.toMatchObject({ reasonCode: 'CREDENTIALS_MISSING' });
});
