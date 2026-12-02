import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';

// Opt-in: only the disposable PostgREST installed from fixtures/catalogs-*.sql; never an existing store.
const restUrl = process.env.CATALOG_TEST_REST_URL;
if (restUrl && !/^http:\/\/127\.0\.0\.1:\d+$/.test(restUrl)) throw new Error('CATALOG_TEST_REST_URL must be a loopback HTTP origin');

afterEach(() => {
  vi.unstubAllGlobals();
  (DualDatabaseManager as unknown as { instance?: unknown }).instance = undefined;
});

describe.skipIf(!restUrl)('DCC-03 — PostgreSQL/PostgREST local, esquema de referencia', () => {
  it('lee por clave y lista, ordena por sequence, conserva parentId y distingue ausencia', async () => {
    // Replace only the Supabase gateway transport with local PostgREST; keep URL validation unchanged.
    const fetchLocal = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://abcdefghij.supabase.co');
      expect(url.pathname.startsWith('/rest/v1/')).toBe(true);
      return fetchLocal(`${restUrl}${url.pathname.slice('/rest/v1'.length)}${url.search}`, init);
    });
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ role: 'catalog_test_reader' })).toString('base64url');
    const token = `${header}.${claims}`;
    const signature = createHmac('sha256', 'synthetic-frenteb-local-test-secret-only').update(token).digest('base64url');
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://abcdefghij.supabase.co', SUPABASE_SERVICE_ROLE_KEY: `${token}.${signature}` }));
    const manager = DualDatabaseManager.getInstance();
    const controller = new CspMarketController(new CspMarketService({} as never, new RuntimeSettings({}), manager), 'test');
    const app = express();
    app.get('/catalogs', controller.getCatalogs);
    app.get('/catalogs/:key', controller.getCatalogs);
    const found = await request(app).get('/catalogs/f2a_strategies').set('X-Datastore-Mode', 'POSTGRES_SUPABASE');
    expect(found.status).toBe(200);
    expect(found.body.data.values.map((v: any) => [v.code, v.sequence])).toEqual([['STRATEGIES', 1], ['CSP', 2], ['CC', 3]]);
    expect(found.body.data.values[1].parentId).toBe(found.body.data.values[0].id);
    expect(found.body.data.values[2].parentId).toBe(found.body.data.values[0].id);
    const listed = await request(app).get('/catalogs');
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual([found.body.data]);
    const missing = await request(app).get('/catalogs/no_such_catalog');
    expect(missing.status).toBe(404);
    expect(JSON.stringify(found.body)).not.toContain(signature);
  });
});
