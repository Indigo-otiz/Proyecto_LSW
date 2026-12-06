// Consumidores congelados (sin editarlos) contra bases instaladas por el instalador: PostgREST con service_role/anon, journal y DDM.
// Solo datos sinteticos en bases efimeras; no hay llamadas a brokers ni a proveedores. Los siete estados canonicos de orden se persisten en ambos motores (#207); un estado fuera del CHECK sigue rechazandose.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MongoClient } from 'mongodb';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { PostgresOrderJournal } from '../../projects/rest-api/options_api/src/journal/postgresOrderJournal.js';
import { OWNER_A, makeIntent, scopeFor } from '../journal/helpers.js';
import { dropMongoDb, ENV, hasMongo, hasRest, installMongoWith, jwt, newMongoName, rand, type Any } from './helpers.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const enabled = hasMongo && hasRest;
if (!enabled) console.warn('[instalador] OMITIDAS: las pruebas de consumidores requieren PostgREST y MongoDB efimeros. Ejecute: bash tests/database/run-local.sh');
const PGS = 'POSTGRES_SUPABASE' as const, MGS = 'MONGODB' as const;
const rest = (p: string, role: string | null, init: RequestInit = {}) => fetch(`${ENV.rest}/${p}`, { ...init, headers: { 'Content-Type': 'application/json', Prefer: 'return=representation', ...(role ? { Authorization: `Bearer ${jwt(role)}`, apikey: jwt(role) } : {}), ...(init.headers as Any) } });

describe.skipIf(!enabled)('consumidores congelados sobre la instalacion', () => {
  const mongoName = newMongoName(); let accountId = ''; let realFetch: typeof fetch; let appUri = '';
  const m = () => DualDatabaseManager.getInstance();

  beforeAll(async () => {
    await installMongoWith(mongoName);
    const su = `sx_app_${rand()}`; const admin = new MongoClient(ENV.mongoAdmin!); await admin.connect();
    await admin.db('admin').command({ createUser: su, pwd: 'p', roles: [{ role: 'readWrite', db: mongoName }] }); await admin.close();
    appUri = ENV.mongoAdmin!.replace('root:rootpw', `${su}:p`).replace('/?authSource=admin&directConnection=true', `/${mongoName}?authSource=admin&directConnection=true`);
    const u = await (await rest('f2a_users', 'service_role', { method: 'POST', body: JSON.stringify({ global_user_id: randomUUID(), email: `${rand()}@ficticio.test`, password_hash: 'x'.repeat(20) }) })).json();
    const a = await (await rest('f2a_broker_accounts', 'service_role', { method: 'POST', body: JSON.stringify({ user_id: u[0].id, broker: 'ALPACA', account_number: `SINT-${rand()}` }) })).json();
    accountId = a[0].id;
    realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (x: string | URL, init?: RequestInit) => realFetch(String(x).replace('https://dummyref.supabase.co/rest/v1', ENV.rest!), init));
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://dummyref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: jwt('service_role'), MONGODB_URI: appUri, MONGODB_DATABASE: mongoName }));
  });
  afterAll(async () => { vi.unstubAllGlobals(); await dropMongoDb(mongoName).catch(() => {}); });

  describe('PostgREST: privilegios efectivos por rol', () => {
    const TABLES = ['catalog_values', 'catalogs', 'f2a_broker_account_verifications', 'f2a_broker_accounts', 'f2a_broker_credentials', 'f2a_market_data_defaults', 'f2a_market_data_providers', 'f2a_order_intents', 'f2a_sync_operations', 'f2a_users'];
    it('anon y authenticated no leen ni escriben ninguna tabla; service_role si', async () => {
      for (const t of TABLES) {
        for (const role of [null, 'anon', 'authenticated']) {
          const r = await rest(`${t}?limit=1`, role); expect([401, 403], `${t} ${role} lectura`).toContain(r.status);
          const w = await rest(t, role, { method: 'POST', body: '{}' }); expect([401, 403], `${t} ${role} escritura`).toContain(w.status);
        }
        const ok = await rest(`${t}?limit=1`, 'service_role'); expect(ok.status, `${t} service_role`).toBe(200);
      }
    });
    it('service_role completa el CRUD del backend sobre una tabla de aplicacion', async () => {
      const code = `SINT_${rand()}`.toUpperCase();
      const ins = await rest('f2a_market_data_providers', 'service_role', { method: 'POST', body: JSON.stringify({ code, display_name: 'Sintetico', adapter_key: 'x-adapter', capabilities: ['QUOTE'] }) });
      expect(ins.status).toBe(201);
      expect((await rest(`f2a_market_data_providers?code=eq.${code}`, 'service_role', { method: 'PATCH', body: JSON.stringify({ enabled: false }) })).status).toBe(200);
      expect((await rest(`f2a_market_data_providers?code=eq.${code}`, 'service_role', { method: 'DELETE' })).status).toBe(200);
    });
  });

  describe('estructura de ordenes (F-5, opcion A) y estados persistidos', () => {
    it('acepta SPOT_STOCK con BUY y strike cero, option_symbol por defecto y estado por defecto CREATED', async () => {
      const r = await rest('f2a_order_intents', 'service_role', { method: 'POST', body: JSON.stringify({ client_order_id: `spot-${rand()}`, account_id: accountId, owner_ref: OWNER_A, broker: 'ALPACA', strategy_type: 'SPOT_STOCK', symbol: 'SPY', order_action: 'BUY', contracts_count: 1, strike_cents: 0 }) });
      expect(r.status).toBe(201); const row = (await r.json())[0];
      expect(row).toMatchObject({ option_symbol: '', status: 'CREATED', order_type: 'LIMIT' });
    });
    it('el diario escribe sus estados canonicos y su comprobacion estructural pasa', async () => {
      const j = new PostgresOrderJournal({ restBaseUrl: ENV.rest!, apiKey: jwt('service_role') });
      expect(await j.ready()).toEqual({ ok: true, missing: [] });
      const scope = scopeFor(j); const intent = makeIntent(accountId);
      const a = await j.append(scope, intent); expect(a.existing).toBe(false); expect(a.record.intent.status).toBe('CREATED');
      let rec = a.record;
      for (const [status, patch] of [['SUBMITTED', undefined], ['ACCEPTED', { brokerOrderId: `b-${rand()}` }], ['FILLED', { filledQuantity: 1, filledAvgPriceCents: 150 }]] as const) {
        rec = await j.transition(scope, intent.id, { expectedRevision: rec.revision, expectedStatus: rec.intent.status }, { status, ...(patch ? { patch } : {}) });
        expect(rec.intent.status).toBe(status);
      }
      expect((await j.getById(scope, intent.id))!.intent.status).toBe('FILLED');
    });
    it('DDM persiste los siete estados canonicos en PostgreSQL y MongoDB; el CHECK sigue rechazando un estado invalido', async () => {
      const base = { id: randomUUID(), accountId, ownerRef: OWNER_A, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'SPY', optionSymbol: 'SPY261218P00400000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 40000, limitPriceCents: 150, orderType: 'LIMIT', requiredCollateralCents: 4000000, requiredShares: 0 };
      for (const status of ['CREATED', 'SUBMITTED', 'ACCEPTED', 'UNKNOWN', 'FILLED', 'REJECTED', 'CANCELLED']) {
        const saved = await m().saveOrderIntent({ ...base, id: randomUUID(), clientOrderId: `st-${status.toLowerCase()}-${rand()}`, status });
        expect(saved.durable, status).toBe(true); expect([...saved.stores].sort(), status).toEqual([MGS, PGS].sort());
      }
      // Control: un estado fuera de los siete lo rechaza el CHECK al insertar directamente.
      const direct = await rest('f2a_order_intents', 'service_role', { method: 'POST', body: JSON.stringify({ client_order_id: `d-${rand()}`, account_id: accountId, owner_ref: OWNER_A, broker: 'ALPACA', strategy_type: 'COVERED_CALL', symbol: 'SPY', order_action: 'SELL_TO_OPEN', contracts_count: 1, strike_cents: 1, status: 'DRAFT' }) });
      expect(direct.status).toBe(400); expect((await direct.json()).code).toBe('23514');
    });
  });

  describe('lecturas de DDM en ambos motores: proveedores, capacidades y catalogos', () => {
    it('proveedores: Supabase 7 con WEBULL deshabilitado; Mongo 9 con WEBULL habilitado, ALPHA_VANTAGE y FMP', async () => {
      const pgP = await m().getMarketDataProviders(PGS); const mgP = await m().getMarketDataProviders(MGS);
      expect(pgP.map((p: Any) => p.code).sort()).toEqual(['ALPACA', 'FINNHUB', 'FRED', 'SEC_EDGAR', 'TRADIER', 'WEBULL', 'YAHOO_FINANCE']);
      expect(mgP.map((p: Any) => p.code).sort()).toEqual(['ALPACA', 'ALPHA_VANTAGE', 'FINNHUB', 'FMP', 'FRED', 'SEC_EDGAR', 'TRADIER', 'WEBULL', 'YAHOO_FINANCE']);
      expect(pgP.find((p: Any) => p.code === 'WEBULL')!.enabled).toBe(false);
      expect(mgP.find((p: Any) => p.code === 'WEBULL')!.enabled).toBe(true);
      expect(mgP.find((p: Any) => p.code === 'WEBULL')!.displayName).toBe('Webull OpenAPI (Paper / Quotes & Greeks)');
    });
    it('capacidades y preferencias por motor, con las diferencias observadas', async () => {
      const caps = async (s: typeof PGS | typeof MGS) => Object.fromEntries((await m().getMarketCapabilities(s)).map((c: Any) => [c.capability, c]));
      const a = await caps(PGS); const b = await caps(MGS);
      for (const k of ['BARS', 'CONTRACT', 'NEWS', 'OPTION_CHAIN', 'OPTION_VOLUME_HISTORY', 'QUOTE']) { expect(a[k].activeProviderCode).toBe('ALPACA'); expect(b[k].activeProviderCode).toBe('ALPACA'); }
      expect(a.GREEKS.activeProviderCode).toBe(''); expect(b.GREEKS.activeProviderCode).toBe('WEBULL');
      expect(a.GREEKS.supportedProviders).toEqual([]); expect(b.GREEKS.supportedProviders.map((p: Any) => p.code)).toEqual(['WEBULL']);
      expect(a.QUOTE.supportedProviders.map((p: Any) => p.code)).not.toContain('WEBULL'); expect(b.QUOTE.supportedProviders.map((p: Any) => p.code)).toContain('WEBULL');
      expect(b.BARS.supportedProviders.map((p: Any) => p.code)).toContain('ALPHA_VANTAGE'); // asociacion conservada aunque no tenga adaptador de velas
      expect(a.FUNDAMENTALS.activeProviderCode).toBe('FINNHUB'); expect(b.MACRO_SERIES.activeProviderCode).toBe('FRED');
    });
    it('catalogos: mismos siete catalogos, 60 nodos, jerarquia y orden en ambos motores', async () => {
      const a = await m().getAllCatalogs(PGS); const b = await m().getAllCatalogs(MGS);
      const shape = (cs: Any[]) => cs.map((c) => ({ key: c.key, n: c.values.length, codes: c.values.map((v: Any) => v.code) }));
      expect(shape(a)).toEqual(shape(b)); expect(a).toHaveLength(7);
      expect(a.reduce((n: number, c: Any) => n + c.values.length, 0)).toBe(60);
      for (const s of [PGS, MGS]) {
        const modos = await m().getCatalogByKey('MODOS', s);
        expect(modos.values.map((v: Any) => v.value)).toEqual(['Modo 1 · Screener', 'Modo 2 · Detalle de activo', 'Modo 3 · Recomendador de estrategia']);
      }
      expect(await m().getCatalogByKey('NO_EXISTE', PGS)).toEqual(await m().getCatalogByKey('NO_EXISTE', MGS));
    });
    it('la preferencia activa se cambia con el mecanismo existente y solo en el almacen elegido', async () => {
      const r = await m().setActiveMarketProvider('QUOTE', 'YAHOO_FINANCE', MGS);
      expect(r.success).toBe(true);
      expect((await m().getMarketCapabilities(MGS)).find((c: Any) => c.capability === 'QUOTE')!.activeProviderCode).toBe('YAHOO_FINANCE');
      expect((await m().getMarketCapabilities(PGS)).find((c: Any) => c.capability === 'QUOTE')!.activeProviderCode).toBe('ALPACA');
    });
  });
});
