import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createDefaultV2Router } from '../../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';

// ARRANQUE PREDETERMINADO REAL (createDefaultV2Router, sin variables de entorno, sin credenciales, sin red): P-1 cerrada.
let server: Server;
let base = '';
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v2', createDefaultV2Router(parseConfiguration({})));
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v2`;
});
afterAll(async () => { await new Promise((r) => server.close(r)); });

const post = (path: string) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

describe('arranque predeterminado: transmisión bloqueada', () => {
  it('las rutas que transmiten o concilian responden 403 TRANSMISSION_DISABLED', async () => {
    for (const path of ['/orders/csp/preview', '/orders/cc/submit', '/orders/intents/x/submit', '/orders/intents/x/reconcile', '/brokers/alpaca/orders', '/brokers/webull/orders', '/trading/reconcile']) {
      const res = await post(path);
      expect(res.status, path).toBe(403);
      expect((await res.json()).error.code).toBe('TRANSMISSION_DISABLED');
    }
  });
  it('/execution/execute y /execution/preflight no están montadas', async () => {
    expect((await post('/execution/execute')).status).toBe(404);
    expect((await post('/execution/preflight')).status).toBe(404);
  });
  it('sin SESSION_SIGNING_KEY la confirmación de intenciones no está disponible (falla cerrado)', async () => {
    const res = await post('/orders/intents/x/confirm');
    expect([401, 404, 501]).toContain(res.status);
  });
});
