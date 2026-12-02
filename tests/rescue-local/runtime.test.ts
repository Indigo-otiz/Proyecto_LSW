import { describe, it, expect } from 'vitest';
import { localPostgrestOrigin, resolveSupabaseRestBaseUrl, resolveSupabaseRestUrl, invalidPersistenceVariables } from '../../projects/rest-api/options_api/src/config/persistenceProfile.js';
import { bootstrap } from '../../projects/rest-api/options_api/src/index.js';
import request from 'supertest';
import { EventEmitter } from 'node:events';
describe('local runtime boundaries', () => {
  it('accepts explicit loopback PostgREST origins and rejects credentials, LAN, alternate encodings, paths and queries', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) expect(resolveSupabaseRestBaseUrl(`http://${host}:25433/`)).toBe(`http://${host}:25433`);
    for (const url of ['http://127.0.0.1','http://127.1:25433','http://2130706433:25433','http://192.168.1.4:25433','http://localhost.evil:25433','http://u:p@localhost:25433','http://localhost:25433/rest/v1','http://localhost:25433?q=x','http://localhost:99999','http://[::1]:25433#x']) expect(localPostgrestOrigin(url)).toBeUndefined();
    expect(invalidPersistenceVariables({ SUPABASE_URL: 'http://127.0.0.1:25433', SUPABASE_SERVICE_ROLE_KEY: 'local', MONGODB_URI: 'mongodb://127.0.0.1:27027', MONGODB_DATABASE: 'api_rescue' })).toContain('SUPABASE_DB_URL');
  });
  it('the local profile never changes what other consumers (order journal) accept, nor the Supabase base', () => {
    expect(resolveSupabaseRestUrl('http://127.0.0.1:25433')).toBeUndefined();
    expect(resolveSupabaseRestBaseUrl('https://abcdefghijklmnop.supabase.co')).toBe('https://abcdefghijklmnop.supabase.co/rest/v1');
  });
  it('blocks every transmission route', async () => {
    const server = Object.assign(new EventEmitter(), { close: (done: () => void) => done() });
    const rt = bootstrap({ environment: () => ({}), listen: () => server, logger: { log: () => {} } });
    for (const path of ['/api/v2/orders/intents/abc/submit', '/api/v2/brokers/alpaca/orders', '/api/v2/orders/csp']) {
      const response = await request(rt.app).post(path).send({ confirmed: true });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('TRANSMISSION_DISABLED');
    }
  });
});
