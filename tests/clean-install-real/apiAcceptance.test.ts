// Aceptación del DualDatabaseManager REAL contra bases instaladas con el instalador DEFINITIVO (paquete database/, destino desechable),
// con PostgreSQL (vía PostgREST local) y MongoDB efímeros. Solo persistencia con datos sintéticos: no hay llamadas a brokers ni a
// proveedores financieros (la respuesta del broker, cuando se necesita, es simulada en memoria).
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { MongoClient } from 'mongodb';
import { assertLocalSandbox, assertDisposableName } from '../persistence-real/safeTarget.js';
import { DualDatabaseManager } from '../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js';
import { RuntimeSettings } from '../../projects/rest-api/options_api/src/config/runtimeSettings.js';
import { OrderIntentStatusSchema } from '../../projects/packages/contracts/src/f2a/orderIntent.js';
import { assertParity, compareViews } from './viewParity.js';
import { installMongoDefinitive, installPostgresDefinitive, resetPgDatabase } from '../database/installFixture.js';
// @ts-expect-error módulo .mjs sin tipos
import { configureBars } from '../../scripts/configure-bars-provider.mjs';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const PG = process.env.REAL_PG_URL, REST = process.env.REAL_POSTGREST_URL, MONGO = process.env.REAL_MONGO_URI;
const enabled = !!(PG && REST && MONGO);
const dbUrl = (name: string) => PG!.replace(/\/[^/]*$/, `/${assertDisposableName(name)}`);
const jwt = (() => { const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role: 'service_role' })}`; return `${h}.${createHmac('sha256', 'x'.repeat(40)).update(h).digest('base64url')}`; })();
type Any = Record<string, any>;
const PGS = 'POSTGRES_SUPABASE' as const, MGS = 'MONGODB' as const;
if (!enabled) console.warn('[instalación limpia] OMITIDAS: las pruebas con almacenes de apiAcceptance no se ejecutan sin PostgreSQL y MongoDB efímeros. Ejecute: bash scripts/verify-clean-install-real.sh');


describe.skipIf(!enabled)('acreditación de contribuciones con el API de persistencia real', () => {
  let realFetch: typeof fetch; let pgc: pg.Client; let mongo: MongoClient; let mdb: ReturnType<MongoClient['db']>;
  const m = () => DualDatabaseManager.getInstance();
  const EMAIL = 'acreditacion@ficticio.test';
  const brokerCalls: string[] = []; let brokerAccount: Any = {};

  beforeAll(async () => {
    assertLocalSandbox(process.env);
    mongo = new MongoClient(MONGO!); await mongo.connect();
    mdb = mongo.db(assertDisposableName('api_mongo')); await mdb.dropDatabase();
    pgc = new pg.Client({ connectionString: dbUrl('api_pg') }); await pgc.connect();
    expect((await pgc.query('SELECT current_database() d')).rows[0].d).toBe('api_pg');
    // Instalación con el instalador definitivo (esquema y semillas aprobadas por motor), en destinos desechables.
    await resetPgDatabase(dbUrl('api_pg'));
    expect(await installPostgresDefinitive(dbUrl('api_pg'))).toMatchObject({ executed: true, phases: ['schema', 'seeds'] });
    expect(await installMongoDefinitive(MONGO!, 'api_mongo')).toMatchObject({ executed: true });
    await pgc.query("NOTIFY pgrst, 'reload schema'");
    await new Promise((r) => setTimeout(r, 1500));
    realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (u: string | URL, init?: RequestInit) => {
      // Respuesta del broker SIMULADA en memoria (D-1): ninguna prueba llama a Alpaca ni a otro proveedor.
      if (String(u) === 'https://paper-api.alpaca.markets/v2/account') { brokerCalls.push(String(u)); return Promise.resolve(new Response(JSON.stringify(brokerAccount), { status: 200 })); }
      return realFetch(String(u).replace('https://dummyref.supabase.co/rest/v1', REST!), init);
    });
    DualDatabaseManager.configure(new RuntimeSettings({ SUPABASE_URL: 'https://dummyref.supabase.co', SUPABASE_SERVICE_ROLE_KEY: jwt, MONGODB_URI: MONGO!, MONGODB_DATABASE: 'api_mongo', CREDENTIAL_ENCRYPTION_KEY: 'synthetic-credential-encryption-key-0001' }));
  });
  afterAll(async () => { vi.unstubAllGlobals(); await pgc?.end(); await mongo?.close(); });

  // Diferencias aprobadas entre los dos motores en las configuraciones de los paquetes de database/seeds (observadas en Supabase y en Atlas):
  // el identificador interno de cada proveedor; WEBULL (deshabilitado y sin GREEKS/IV en Supabase; habilitado, con IV y preferencia de GREEKS en
  // Mongo); ALPHA_VANTAGE y FMP solo en Mongo; y, por ello, las listas de proveedores admitidos de las capacidades que esos proveedores declaran.
  const MONGO_ONLY = ['ALPHA_VANTAGE', 'FMP'];
  const APPROVED_CAPABILITY_PATHS = [
    'capabilities.BARS.supportedProviders[].code', 'capabilities.BARS.supportedProviders[].displayName',
    'capabilities.CORPORATE_ACTIONS.supportedProviders[].code', 'capabilities.CORPORATE_ACTIONS.supportedProviders[].displayName',
    'capabilities.FUNDAMENTALS.supportedProviders[].code', 'capabilities.FUNDAMENTALS.supportedProviders[].displayName',
    'capabilities.GREEKS.activeProviderCode', 'capabilities.GREEKS.activeProviderName',
    'capabilities.GREEKS.supportedProviders[].code', 'capabilities.GREEKS.supportedProviders[].displayName',
    'capabilities.OPTION_CHAIN.supportedProviders[].code', 'capabilities.OPTION_CHAIN.supportedProviders[].displayName',
    'capabilities.QUOTE.supportedProviders[].code', 'capabilities.QUOTE.supportedProviders[].displayName',
  ];
  const keyed = (rows: Any[], k: string): Any => Object.fromEntries(rows.map((r) => [r[k], r]));
  const approvedPaths = (codes: string[]) => [
    ...codes.map((c) => `providers.${c}.id`),
    'providers.WEBULL.displayName', 'providers.WEBULL.enabled', 'providers.WEBULL.capabilities[]',
    ...MONGO_ONLY.flatMap((c) => ['adapterKey', 'capabilities[]', 'code', 'displayName', 'enabled', 'id'].map((f) => `providers.${c}.${f}`)),
    ...APPROVED_CAPABILITY_PATHS,
  ];

  it('[catalogo-proveedores-mercado] T-11: respuestas de ambos almacenes conformes a las configuraciones aprobadas; solo difieren las diferencias aprobadas', async () => {
    const view = async (s: typeof PGS | typeof MGS) => ({ providers: keyed(await m().getMarketDataProviders(s), 'code'), capabilities: keyed(await m().getMarketCapabilities(s), 'capability') });
    const a = await view(PGS), b = await view(MGS);
    // Contenido de cada configuración aprobada: Supabase 7 proveedores; Mongo 9 (con ALPHA_VANTAGE y FMP).
    expect(Object.keys(a.providers).sort()).toEqual(['ALPACA', 'FINNHUB', 'FRED', 'SEC_EDGAR', 'TRADIER', 'WEBULL', 'YAHOO_FINANCE']);
    expect(Object.keys(b.providers).sort()).toEqual(['ALPACA', 'ALPHA_VANTAGE', 'FINNHUB', 'FMP', 'FRED', 'SEC_EDGAR', 'TRADIER', 'WEBULL', 'YAHOO_FINANCE']);
    const codes = Object.keys(b.providers);
    const allowed = [...new Set(approvedPaths(codes))].sort();
    // Paridad exacta: la diferencia entre motores son exactamente las rutas aprobadas, ni una más ni una menos.
    const diffPaths = [...new Set(compareViews(a, b, []).differences.map((d) => d.path))].sort();
    expect(diffPaths).toEqual(allowed);
    const r = compareViews(a, b, allowed);
    expect(r.equal).toBe(true); expect(r.unknown).toEqual([]); expect(r.differences).toEqual([]);
    // Controles negativos: una diferencia no aprobada, un campo desconocido y una preferencia incorrecta hacen fallar la comprobación nombrando el campo.
    const broken = JSON.parse(JSON.stringify(b)); broken.providers.ALPACA.displayName = 'Otro';
    expect(compareViews(a, broken, allowed).differences.map((d: Any) => d.path)).toEqual(['providers.ALPACA.displayName']);
    expect(() => assertParity(a, broken, allowed)).toThrow(/providers\.ALPACA\.displayName/);
    const wrongPref = JSON.parse(JSON.stringify(b)); wrongPref.capabilities.QUOTE.activeProviderCode = 'YAHOO_FINANCE';
    expect(compareViews(a, wrongPref, allowed).differences.map((d: Any) => d.path)).toEqual(['capabilities.QUOTE.activeProviderCode']);
    const extra = JSON.parse(JSON.stringify(b)); extra.providers.ALPACA.campoNuevo = 1;
    expect(compareViews(a, extra, allowed).differences.map((d: Any) => d.path)).toEqual(['providers.ALPACA.campoNuevo']);
    // sin las diferencias aprobadas, el identificador interno rompe la paridad; una ruta declarada inexistente no se exonera en silencio
    expect(compareViews(a, b, []).differences.map((d: Any) => d.path)).toContain('providers.ALPACA.id');
    expect(compareViews(a, b, [...allowed, 'capabilities.NO_EXISTE.activeProviderCode']).unknown).toEqual(['capabilities.NO_EXISTE.activeProviderCode']);
    // contenido por motor (WEBULL, GREEKS, CONTRACT, IV, OPTION_VOLUME_HISTORY)
    expect(a.providers.WEBULL).toMatchObject({ enabled: false }); expect(b.providers.WEBULL).toMatchObject({ enabled: true });
    for (const [v, name] of [[a, 'PostgreSQL'], [b, 'MongoDB']] as const) {
      expect(v.capabilities.QUOTE.activeProviderCode, name).toBe('ALPACA');
      expect(v.capabilities.CONTRACT.activeProviderCode, name).toBe('ALPACA'); // CONTRACT = ALPACA en ambos motores (semilla aprobada)
      expect(Object.keys(v.capabilities), name).not.toContain('IV'); // IV no se ofrece como capacidad seleccionable
      expect(v.capabilities.OPTION_VOLUME_HISTORY.supportedProviders.map((p: Any) => p.code).sort(), name).toEqual(['ALPACA', 'TRADIER']);
    }
    expect(a.capabilities.QUOTE.supportedProviders.map((p: Any) => p.code)).not.toContain('WEBULL'); // WEBULL deshabilitado: nadie lo ofrece en Supabase
    expect(a.capabilities.GREEKS.activeProviderCode).toBe(''); expect(a.capabilities.GREEKS.supportedProviders).toEqual([]);
    expect(b.capabilities.GREEKS.activeProviderCode).toBe('WEBULL'); expect(b.capabilities.QUOTE.supportedProviders.map((p: Any) => p.code)).toContain('WEBULL');
  });

  it('[catalogo-proveedores-mercado] DCI-07/DCI-12: sin fallback; un proveedor deshabilitado no se elige y la preferencia queda aislada por almacén', async () => {
    expect((await m().setActiveMarketProvider('OPTION_CHAIN', 'WEBULL', PGS)).success).toBe(false); // registrado, deshabilitado
    expect((await m().setActiveMarketProvider('NEWS', 'YAHOO_FINANCE', PGS)).success).toBe(false); // no soporta la capacidad
    expect((await m().setActiveMarketProvider('OPTION_CHAIN', 'YAHOO_FINANCE', PGS)).success).toBe(true);
    const pgCaps = await m().getMarketCapabilities(PGS), moCaps = await m().getMarketCapabilities(MGS);
    expect(pgCaps.find((c) => c.capability === 'OPTION_CHAIN')!.activeProviderCode).toBe('YAHOO_FINANCE');
    expect(moCaps.find((c) => c.capability === 'OPTION_CHAIN')!.activeProviderCode).toBe('ALPACA'); // el otro almacén no cambió
    await m().setActiveMarketProvider('OPTION_CHAIN', 'ALPACA', PGS); // restituye para las demás pruebas
  });

  it('[catalogo-proveedores-mercado] S-4: la instalación es compatible con scripts/configure-bars-provider.mjs (solo lectura, sin escribir)', async () => {
    for (const s of [PGS, MGS]) {
      const rep = await configureBars(m(), s, { apply: false });
      expect(rep).toMatchObject({ decision: 'ALREADY_CONFIGURED', alpacaDeclaresBars: true, written: false, mode: 'DRY_RUN_READ_ONLY', includesCredentials: false });
      expect(rep.before.find((c: Any) => c.capability === 'BARS').activeProviderCode).toBe('ALPACA');
    }
  });

  let pgAccount = '', moAccount = '';
  it('[identidad-sesion-educativa] T-13: registro, inicio de sesión y auditoría de registro persisten en el almacén elegido', async () => {
    const r = await m().registerBilateral(EMAIL, 'clave-sintetica', 'Prueba');
    expect(r.pgSuccess).toBe(true); expect(r.mongoSuccess).toBe(true);
    expect((await pgc.query(`SELECT count(*)::int n FROM f2a_users WHERE email=$1`, [EMAIL])).rows[0].n).toBe(1);
    expect((await pgc.query(`SELECT count(*)::int n FROM f2a_sync_operations WHERE operation_type='REGISTER'`)).rows[0].n).toBe(1);
    expect(await mdb.collection('users').countDocuments({ email: EMAIL })).toBe(1);
    expect(await mdb.collection('syncOperations').countDocuments({})).toBeGreaterThanOrEqual(1);
    for (const s of [PGS, MGS]) { const l = await m().loginUser(EMAIL, 'clave-sintetica', s, 'ALPACA'); expect(l.success).toBe(true); }
    // un segundo usuario con el mismo correo lo rechaza el almacén (unicidad)
    await expect(pgc.query(`INSERT INTO f2a_users (global_user_id,email,password_hash) VALUES (gen_random_uuid(),$1,'h')`, [EMAIL])).rejects.toThrow(/duplicate key|unique/i);
    await expect(mdb.collection('users').insertOne({ email: EMAIL, globalUserId: 'otro-id' })).rejects.toThrow(/duplicate key|E11000/i);
  });

  it('[cuentas-broker-custodia] T-13: el alta de cuenta sin respuesta del broker escribe alias, identificador global y options_level 0; custodia y verificación se persisten', async () => {
    expect((await pgc.query(`SELECT count(*)::int n FROM f2a_broker_accounts a JOIN f2a_users u ON u.id=a.user_id WHERE u.email=$1 AND a.alias IS NOT NULL AND a.global_user_id IS NOT NULL`, [EMAIL])).rows[0].n).toBe(0); // #109: alta sin demos ni saldo inventado
    const a = await m().addBrokerAccount({ email: EMAIL, datastore: PGS, broker: 'ALPACA', accountNumber: 'ACRED-ALP-1', alias: 'Cuenta de acreditación', totalCashUSD: 1000 });
    expect(a.success).toBe(true); pgAccount = a.account!.id;
    const row = (await pgc.query(`SELECT options_level, alias, global_user_id FROM f2a_broker_accounts WHERE id=$1`, [pgAccount])).rows[0];
    // D-1 (B1): sin respuesta del broker el nivel es desconocido y el código congelado escribe 0; el nivel detectado se comprueba aparte.
    expect(row.options_level).toBe(0); expect(row.alias).toBe('Cuenta de acreditación'); expect(row.global_user_id).not.toBeNull();
    const b = await m().addBrokerAccount({ email: EMAIL, datastore: MGS, broker: 'ALPACA', accountNumber: 'ACRED-ALP-1', alias: 'Cuenta de acreditación', totalCashUSD: 1000 });
    expect(b.success).toBe(true); moAccount = b.account!.id;
    expect((await mdb.collection('users').findOne({ email: EMAIL }))!.brokerAccounts.some((x: Any) => x.accountNumber === 'ACRED-ALP-1')).toBe(true);
    const rec = { status: 'VERIFIED_READ_ONLY', verifiedAt: '2026-11-15T00:00:00.000Z' };
    expect(await m().saveAccountVerification({ accountId: pgAccount, datastore: PGS, record: rec })).toBe(true);
    expect(await m().getAccountVerification({ email: EMAIL, accountId: pgAccount, datastore: PGS })).toEqual(rec);
    expect(await m().saveAccountVerification({ accountId: moAccount, datastore: MGS, record: rec })).toBe(true);
    expect(await m().getAccountVerification({ email: EMAIL, accountId: moAccount, datastore: MGS })).toEqual(rec);
    // la verificación se elimina en cascada al borrar la cuenta (PostgreSQL)
    await pgc.query(`DELETE FROM f2a_broker_accounts WHERE id=$1`, [pgAccount]);
    expect((await pgc.query(`SELECT count(*)::int n FROM f2a_broker_account_verifications WHERE broker_account_id=$1`, [pgAccount])).rows[0].n).toBe(0);
    pgAccount = (await m().addBrokerAccount({ email: EMAIL, datastore: PGS, broker: 'ALPACA', accountNumber: 'ACRED-ALP-2', alias: 'Cuenta 2', totalCashUSD: 1000 })).account!.id;
  });

  it('[cuentas-broker-custodia] T-13 (D-1): con la respuesta simulada del broker el alta persiste el options_level realmente detectado, el saldo y la custodia cifrada', async () => {
    brokerAccount = { cash: '2500.50', account_number: 'ACRED-ALP-DET', options_approved_level: 3 }; brokerCalls.length = 0;
    const a = await m().addBrokerAccount({ email: EMAIL, datastore: PGS, broker: 'ALPACA', accountNumber: 'SIN-USAR-1', alias: 'Cuenta detectada', apiKey: 'SYNTH_API_KEY', secretKey: 'SYNTH_SECRET_KEY' });
    expect(a.success).toBe(true); expect(brokerCalls).toEqual(['https://paper-api.alpaca.markets/v2/account']);
    const row = (await pgc.query(`SELECT options_level, account_number, total_cash_cents FROM f2a_broker_accounts WHERE id=$1`, [a.account!.id])).rows[0];
    expect(row).toMatchObject({ options_level: 3, account_number: 'ACRED-ALP-DET' }); expect(Number(row.total_cash_cents)).toBe(250050);
    const cred = (await pgc.query(`SELECT encrypted_payload, key_id, status FROM f2a_broker_credentials WHERE broker_account_id=$1`, [a.account!.id])).rows[0];
    expect(cred.status).toBe('ACTIVE'); expect(cred.encrypted_payload).not.toContain('SYNTH'); expect(Buffer.from(cred.encrypted_payload, 'base64').toString('utf8')).not.toContain('SYNTH');
    brokerAccount = { cash: '10', account_number: 'ACRED-ALP-DET-2', options_approved_level: 2 };
    const b = await m().addBrokerAccount({ email: EMAIL, datastore: MGS, broker: 'ALPACA', accountNumber: 'SIN-USAR-2', alias: 'Cuenta detectada', apiKey: 'SYNTH_API_KEY', secretKey: 'SYNTH_SECRET_KEY' });
    expect(b.success).toBe(true);
    expect((await mdb.collection('users').findOne({ email: EMAIL }))!.brokerAccounts.find((x: Any) => x.accountNumber === 'ACRED-ALP-DET-2')).toMatchObject({ optionsLevel: 2 });
    brokerAccount = {};
  });

  it('[diario-ordenes] T-13 (D-2, escritor del diario): el CHECK de estados acepta exactamente los siete estados del contrato de dominio', async () => {
    const states = OrderIntentStatusSchema.options; expect(states).toHaveLength(7);
    for (const [i, status] of states.entries()) {
      const cid = `acred-jrn-${status.toLowerCase()}-${i}`;
      await pgc.query(`INSERT INTO f2a_order_intents (client_order_id, account_id, owner_ref, broker, strategy_type, symbol, option_symbol, order_action, contracts_count, strike_cents, status) VALUES ($1,$2,'acreditacion','ALPACA','CASH_SECURED_PUT','SPY','SPY261218P00500000','SELL_TO_OPEN',1,50000,$3)`, [cid, pgAccount, status]);
      expect((await pgc.query(`SELECT status FROM f2a_order_intents WHERE client_order_id=$1`, [cid])).rows[0].status).toBe(status);
    }
    await expect(pgc.query(`INSERT INTO f2a_order_intents (client_order_id, account_id, owner_ref, broker, strategy_type, symbol, option_symbol, order_action, contracts_count, strike_cents, status) VALUES ('acred-jrn-malo',$1,'a','ALPACA','CASH_SECURED_PUT','SPY','S','SELL_TO_OPEN',1,1,'DRAFT')`, [pgAccount])).rejects.toThrow(/f2a_order_intents_status_check|check constraint/i);
  });

  it('[diario-ordenes] T-13 (D-2, escritor del DDM; limitación B2 documentada): el DDM persiste en MongoDB los siete estados y en PostgreSQL solo los que su traducción deja dentro del CHECK', async () => {
    // B2: el DDM congelado traduce CREATED→DRAFT y ACCEPTED→PENDING_BROKER (y reduce otros a DRAFT); el CHECK aprobado de siete estados los rechaza en PostgreSQL.
    // Es una limitación del código congelado, no un PASS: si el DDM o el CHECK cambian, esta comprobación falla y exige una decisión.
    const bothStores = [MGS, PGS].sort();
    const expectedStores: Record<string, string[]> = { CREATED: [MGS], SUBMITTED: [MGS], ACCEPTED: [MGS], UNKNOWN: [MGS], CANCELLED: [MGS], FILLED: bothStores, REJECTED: bothStores };
    for (const [i, status] of OrderIntentStatusSchema.options.entries()) {
      const cid = `acred-ddm-${status.toLowerCase()}-${i}`;
      const res = await m().saveOrderIntent({ id: crypto.randomUUID(), clientOrderId: cid, accountId: pgAccount, ownerRef: 'acreditacion', broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT', symbol: 'SPY', optionSymbol: 'SPY261218P00500000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 50000, limitPriceCents: 120, orderType: 'LIMIT', requiredCollateralCents: 5000000, requiredShares: 0, status });
      expect([...res.stores].sort(), status).toEqual(expectedStores[status]);
      expect((await mdb.collection('orderIntents').findOne({ clientOrderId: cid }))!.status, status).toBe(status);
      const inPg = (await pgc.query(`SELECT status FROM f2a_order_intents WHERE client_order_id=$1`, [cid])).rows;
      expect(inPg.length, status).toBe(expectedStores[status].includes(PGS) ? 1 : 0);
    }
    expect((await m().listOrderIntents(pgAccount)).length).toBeGreaterThanOrEqual(7);
  });
});
