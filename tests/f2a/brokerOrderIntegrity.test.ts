/**
 * PRUEBAS DE REGRESIÓN INVERSAS PARA EL APPLY (nivel L0, sin red y sin credenciales reales).
 *
 * Afirman el comportamiento CORRECTO. Activas desde la fase 1 del APPLY. Cada una es la inversa de una prueba de `characterization.test.ts` (mapa en
 * README.md). Las que dependen de una interfaz que aún no existe quedan como `todo` y definen el criterio.
 *
 * Doble de prueba = `TEST_DOUBLE`: ninguna de estas pruebas certifica conectividad real ni un broker.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const t = it;
/** Pendientes de la fase 2 (verificación de cuentas, custodia de credenciales, canal IBKR, interfaz): se omiten con su tarea. */
const later = it.skip;

const SRC = new URL('../../projects/rest-api/options_api/src/', import.meta.url).href;
const load = (p: string) => import(/* @vite-ignore */ `${SRC}${p}`);
const UI = new URL('../../projects/frontend/options-ui/src/', import.meta.url);
const read = (base: URL, rel: string) => readFileSync(fileURLToPath(new URL(rel, base)), 'utf8');
const api = (rel: string) => read(new URL(SRC), rel);

const ACCOUNT = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const intent: any = {
  id: 'i1', clientOrderId: 'int-1', accountId: ACCOUNT, ownerRef: 'o', broker: 'X', strategyType: 'CASH_SECURED_PUT',
  symbol: 'AAPL', optionSymbol: 'AMD301220P00150000', orderAction: 'SELL_TO_OPEN', contractsCount: 1,
  strikeCents: 15000, limitPriceCents: 155, orderType: 'LIMIT', requiredCollateralCents: 1500000, requiredShares: 0,
  status: 'CREATED', brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null,
  createdAt: 'x', updatedAt: 'x',
};
const respond = (status: number) => (async () => new Response('{"message":"x"}', { status })) as any;
const down = () => (async () => { throw new Error('fetch failed ECONNREFUSED'); }) as any;

describe('A. Autenticidad de las respuestas', () => {
  t('R-H01 Alpaca: ningún 401 produce ACCEPTED, con cualquier clave', async () => {
    const { AlpacaPaperBrokerAdapter } = await load('adapters/brokers/alpaca/alpacaPaperAdapter.ts');
    const a = new AlpacaPaperBrokerAdapter({ fetchFn: respond(401) });
    for (const apiKey of ['', 'test-key', 'demo-abc', 'otra']) {
      const r = await a.submitOrder(intent, { apiKey, secretKey: '', paper: true });
      expect(r.status).not.toBe('ACCEPTED');
      expect(r.brokerOrderId ?? null).toBeNull();
    }
  });
  t('R-H02 Alpaca: ante 401 no se fabrica una cuenta', async () => {
    const { AlpacaPaperBrokerAdapter } = await load('adapters/brokers/alpaca/alpacaPaperAdapter.ts');
    await expect(new AlpacaPaperBrokerAdapter({ fetchFn: respond(401) }).getAccount({ apiKey: '', secretKey: '', paper: true })).rejects.toBeDefined();
  });
  t('R-H03 Webull: ningún 401 ni 404 produce ACCEPTED', async () => {
    const { WebullPaperBrokerAdapter } = await load('adapters/brokers/webull/webullPaperAdapter.ts');
    for (const status of [401, 404]) {
      const r = await new WebullPaperBrokerAdapter({ fetchFn: respond(status) }).submitOrder(intent, { apiKey: 'cualquiera', secretKey: 's', paper: true });
      expect(r.status).not.toBe('ACCEPTED');
    }
  });
  t('R-H04 Webull: ante 401 no se fabrica una cuenta', async () => {
    const { WebullPaperBrokerAdapter } = await load('adapters/brokers/webull/webullPaperAdapter.ts');
    await expect(new WebullPaperBrokerAdapter({ fetchFn: respond(401) }).getAccount({ apiKey: 'cualquiera', secretKey: 's', paper: true })).rejects.toBeDefined();
  });
  t('R-H05 IBKR Gateway caído: ni ACCEPTED, ni FILLED, ni saldo', async () => {
    const { IbkrGatewayBrokerAdapter } = await load('adapters/brokers/ibkr/ibkrGatewayAdapter.ts');
    const a = new IbkrGatewayBrokerAdapter({ fetchFn: down() });
    const cred: any = { apiKey: 'k', secretKey: 's', paper: true, baseUrl: 'https://127.0.0.1:5000/v1/api' };
    expect((await a.submitOrder(intent, cred)).status).not.toBe('ACCEPTED');
    expect((await a.getOrderStatus('int-1', cred)).status).not.toBe('FILLED');
    await expect(a.getAccount(cred)).rejects.toBeDefined();
  });
  t('R-H06 IBKR TWS: test-key no evita el transporte ni fabrica un identificador', async () => {
    const { IbkrTwsBrokerAdapter } = await load('adapters/brokers/ibkr/ibkrTwsBrokerAdapter.ts');
    const calls: string[] = [];
    const transport = { read: async (action: string) => { calls.push(action); return { permId: 999, status: 'Submitted' }; } };
    const r = await new IbkrTwsBrokerAdapter({ transport } as any).submitOrder(intent, { apiKey: 'test-key', secretKey: '', paper: true, baseUrl: 'SANDBOX' } as any);
    expect(calls).toContain('placeOrder');
    expect(String(r.brokerOrderId ?? '')).not.toMatch(/^tws-paper-/);
  });
  t('R-H19 el estado de IBKR no se declara CONNECTED sin un sondeo', async () => {
    const { TradingReconciliationController } = await load('controllers/f2a/tradingReconciliationController.ts');
    let body: any; const res: any = { status() { return this; }, json(b: any) { body = b; return this; } };
    await new TradingReconciliationController({} as any).getIbkrGatewayStatus({} as any, res);
    expect(body?.data?.status).not.toBe('CONNECTED');
  });
  it.todo('R-H02/H04/H05 resultados de adaptador con `provenance` obligatorio; un doble solo produce TEST_DOUBLE (tarea 1.6)');
});

describe('B. Credenciales, destinos y etapas', () => {
  const mkController = async () => {
    const { OrderIntentController } = await load('controllers/f2a/orderIntentController.ts');
    const created: any[] = []; const submitted: any[] = [];
    const service: any = { createIntent: async (i: any) => { created.push(i); return { intent: { id: 'i1' }, isExisting: false }; } };
    const exec: any = { submitOrder: async (id: string, credentials: any) => { submitted.push({ id, credentials }); return { intent: { id }, submission: {}, preflight: {} }; } };
    const res: any = { code: 0, status(n: number) { this.code = n; return this; }, json() { return this; } };
    const body = (accountId: string) => ({ body: { broker: 'IBKR', accountId, clientIntentId: 'client-intent-01', strategyType: 'CASH_SECURED_PUT', symbol: 'AMD',
      optionSymbol: 'AMD301220P00150000', contractsCount: 1, strikeCents: 15000, limitPriceCents: 420, orderType: 'LIMIT' }, headers: {} });
    return { c: new OrderIntentController(service, exec, { get: () => undefined } as any), created, submitted, res, body };
  };
  t('R-H09 crear una intención no transmite, aunque llegue clientIntentId', async () => {
    const { c, submitted, res, body } = await mkController();
    await c.createIntent(body(ACCOUNT) as any, res, () => {});
    expect(submitted).toHaveLength(0);
  });
  t('R-H25 un accountId inválido no se sustituye por una cuenta de demostración', async () => {
    const { c, created, res, body } = await mkController();
    await c.createIntent(body('no-es-uuid') as any, res, () => {});
    expect(created).toHaveLength(0);
    expect(res.code).toBeGreaterThanOrEqual(400);
  });
  t('R-H08 sin credenciales configuradas no se transmite con valores de marcador', async () => {
    const { c, submitted, res, body } = await mkController();
    await c.createIntent({ ...body(ACCOUNT), body: { ...body(ACCOUNT).body, autoSubmit: true } } as any, res, () => {});
    for (const s of submitted) expect(s.credentials).not.toMatchObject({ apiKey: 'test-key' });
    expect(submitted.every((s) => s.credentials.baseUrl !== 'SANDBOX')).toBe(true);
  });
  t('R-H11 un host real no se acepta aunque llegue en credentials.baseUrl', async () => {
    const { AlpacaPaperBrokerAdapter } = await load('adapters/brokers/alpaca/alpacaPaperAdapter.ts');
    let calls = 0; const spy = (async () => { calls++; return new Response('{}', { status: 200 }); }) as any;
    await expect(new AlpacaPaperBrokerAdapter({ fetchFn: spy }).getAccount({ apiKey: 'x', secretKey: 'y', paper: true, baseUrl: 'https://api.alpaca.markets' } as any)).rejects.toBeDefined();
    expect(calls).toBe(0);
  });
  t('R-H18 el cliente no duplica la clave secreta en x-signature', () => {
    expect(/h\['x-signature'\] = this\.activeSecretKey/.test(read(UI, 'services/api.ts'))).toBe(false);
  });
  later('R-H24 las credenciales no se guardan como base64 etiquetado «encrypted_payload»', () => {
    const d = api('persistence/dualDatabaseManager.ts');
    expect(/toString\('base64'\)[\s\S]{0,400}encrypted_payload: cipherPayload/.test(d)).toBe(false);
  });
  it.todo('R-H08 sin credenciales: 503 CONFIGURATION_INCOMPLETE y ninguna transmisión (tarea 2.2)');
  it.todo('R-H08/H18 control de acceso y custodia segura de credenciales resueltos antes de habilitar cualquier transmisión (tareas 2.4 y 2.5)');
  it.todo('R-ruta ninguna ruta alias elude validación, token, journal ni guarda de destinos (tarea 3.4)');
});

describe('C. Estados de transmisión, journal y conciliación', () => {
  t('R-H10 un FILLED sin procedencia de broker no acredita prima', async () => {
    const { InMemoryF2ARepository } = await load('repositories/f2a/inMemoryF2aRepository.ts');
    const { OrderIntentService } = await load('services/f2a/orderIntentService.ts');
    const { OrderExecutionService } = await load('services/f2a/orderExecutionService.ts');
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: ACCOUNT, userId: 'u', broker: 'IBKR', accountNumber: 'X', environment: 'PAPER', totalCashCents: 3_000_000, reservedCollateralCents: 0, availableFreeCashCents: 3_000_000, isActive: true, cashSource: 'BROKER' });
    const adapter: any = { brokerId: 'IBKR', getAccount: async () => ({}), preflightOrder: async () => ({ passed: true }), cancelOrder: async () => false,
      submitOrder: async (i: any) => ({ status: 'ACCEPTED', clientOrderId: i.clientOrderId, brokerOrderId: 'b-1' }),
      getOrderStatus: async (c: string) => ({ clientOrderId: c, brokerOrderId: 'b-1', status: 'FILLED', filledQuantity: 1, filledAvgPriceCents: 155 }) }; // sin provenance
    const exec = new OrderExecutionService(repo, repo, repo, new Map<any, any>([['IBKR', adapter]]));
    const created = await new OrderIntentService(repo, repo, repo).createIntent({ clientOrderId: 'r-h10-1', accountId: ACCOUNT, broker: 'IBKR', strategyType: 'CASH_SECURED_PUT',
      symbol: 'AMD', optionSymbol: 'AMD301220P00150000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 15000, limitPriceCents: 420, orderType: 'LIMIT' } as any, 'u');
    await exec.submitOrder(created.intent.id, {} as any);
    const before = (await repo.getAccountCash(ACCOUNT)).totalCashCents;
    await exec.reconcileOrder(created.intent.id, {} as any);
    expect((await repo.getAccountCash(ACCOUNT)).totalCashCents).toBe(before);
  });
  t('R-H12 un resultado UNKNOWN no se registra como REJECTED y el preflight exige datos de saldo', async () => {
    const { MultibrokerExecutionService } = await load('services/brokers/multibrokerExecutionService.ts');
    const fake: any = { brokerId: 'IBKR', submitOrder: async (i: any) => ({ status: 'UNKNOWN', clientOrderId: i.clientOrderId, brokerOrderId: null }) };
    const s = new MultibrokerExecutionService({ ibkrAdapter: fake });
    const p: any = { accountId: ACCOUNT, broker: 'IBKR', strategyType: 'COVERED_CALL', underlyingSymbol: 'AAPL', strikePrice: 150, expirationDate: '2026-12-18', optionType: 'CALL', contractsCount: 1, credentials: { apiKey: '', secretKey: '' } };
    expect((await s.executeOrder(p)).intent.status).toBe('UNKNOWN');
    expect(s.validatePreflight({ ...p, strategyType: 'CASH_SECURED_PUT', strikePrice: 500, contractsCount: 50 }).passed).toBe(false);
  });
  it.todo('R-H17 un UNKNOWN sobrevive a un reinicio: con un repositorio nuevo la cuenta sigue bloqueada (tarea 4.1 y 4.5)');
  it.todo('R-D2 tabla de clasificación: cada fila de design.md D2 produce su categoría; ante la duda, UNKNOWN (tarea 1.7)');
  it.todo('R-D2 un timeout con resultado incierto jamás produce un segundo POST, ni automático ni por reintento de transporte (tarea 4.2)');
  it.todo('R-H06 conciliación de TWS por brokerOrderId/permId guardado en la intención (tarea 4.4)');
  it.todo('R-D3 identidad y datos de ejecución verificados: cuenta, identificador, símbolo, lado y cantidad coinciden con la intención (tarea 4.3)');
});

describe('D. Interfaz y verificación de cuentas IBKR', () => {
  later('R-H13 la interfaz no imprime «200 OK» sin llamadas ni genera cuentas DU ficticias', () => {
    const v = read(UI, 'screens/ConnectionsView.tsx');
    expect(v.includes('PostgreSQL / Supabase: 200 OK')).toBe(false);
    expect(/Math\.random\(\) \* 9000000/.test(v)).toBe(false);
  });
  later('R-H23 el botón de guardar queda deshabilitado hasta que el backend confirme la verificación', () => {
    const v = read(UI, 'screens/ConnectionsView.tsx');
    const btn = v.slice(v.indexOf('<Button type="submit"'), v.indexOf('Guardar Cuenta en BD de Sesión'));
    expect(btn.includes('disabled')).toBe(true);
  });
  later('R-H07 el canal IBKR elegido no se normaliza antes de registrar la cuenta', () => {
    expect(read(UI, 'context/AppContext.tsx').includes(".replace('_GATEWAY', '').replace('_TWS', '')")).toBe(false);
  });
  later('R-H23 el backend no registra una cuenta cuando falla la consulta al broker ni impone $1 000 000 a IBKR', () => {
    const d = api('persistence/dualDatabaseManager.ts');
    expect(d.includes('finalCashUSD = 1000000')).toBe(false);
    expect(d.includes("console.warn('Alpaca balance auto-query fallback:'")).toBe(false);
  });
  it.todo('IBKR-V1 conexión exitosa por IBKR_TWS: identidad, entorno PAPER, moneda, efectivo, efectivo disponible y poder de compra con fecha y procedencia');
  it.todo('IBKR-V2 conexión exitosa por IBKR_GATEWAY con las mismas garantías');
  it.todo('IBKR-V3 cuenta incorrecta: el número detectado no coincide con el que se pretende registrar → no se guarda');
  it.todo('IBKR-V4 sesión expirada del Gateway → motivo visible y no se guarda');
  it.todo('IBKR-V5 broker inaccesible (TWS o Gateway) → motivo visible, sin simulador y sin conmutar de canal');
  it.todo('IBKR-V6 saldo cero auténtico se conserva como cero y se distingue de saldo ausente');
  it.todo('IBKR-V7 saldo ausente → no se sustituye por cero, 25 000 ni 1 000 000, y no se guarda como verificada');
  it.todo('IBKR-V8 canal incorrecto: una prueba emitida para un canal no sirve para registrar el otro');
  it.todo('IBKR-V9 pérdida de conexión tras el registro: la cuenta no se presenta como conectada en la sesión siguiente sin nueva consulta');
  it.todo('IBKR-V10 `verified: true` enviado por el cliente se ignora; el servidor exige su propia prueba corta ligada a sesión, cuenta y canal');
  it.todo('IBKR-V11 ninguna respuesta simulada permite guardar una cuenta como conectada');
  it.todo('IBKR-V12 la verificación solo emite operaciones de lectura: cero órdenes');
});

describe('Fase 1: clasificación D2, destinos PAPER y compuerta P-1', () => {
  t('D2 tabla de clasificación: 2xx con id = ACCEPTED; 4xx con carga = rechazo del broker; el resto = UNKNOWN', async () => {
    const { classifySubmission } = await load('adapters/brokers/transmissionPolicy.ts');
    const c = (o: any) => classifySubmission({ clientOrderId: 'c', ...o });
    expect(c({ httpStatus: 201, body: { id: 'b1' } })).toMatchObject({ status: 'ACCEPTED', brokerOrderId: 'b1', provenance: 'BROKER_RESPONSE' });
    expect(c({ httpStatus: 401, body: { message: 'forbidden' } })).toMatchObject({ status: 'REJECTED', reasonCode: 'BROKER_REJECTED_AUTH' });
    expect(c({ httpStatus: 422, body: { message: 'bad qty' } })).toMatchObject({ status: 'REJECTED', reasonCode: 'BROKER_REJECTED' });
    for (const o of [
      { httpStatus: 200, body: {} }, { httpStatus: 200 }, { httpStatus: 404 }, { httpStatus: 401 }, { httpStatus: 500, body: { message: 'x' } },
      { httpStatus: 502 }, { error: new Error('timeout') },
    ]) expect(c(o).status).toBe('UNKNOWN');
    expect(c({ error: Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }) })).toMatchObject({ status: 'REJECTED', reasonCode: 'NOT_SENT_UNREACHABLE' });
  });
  t('H-01 un 401 sin carga reconocible es UNKNOWN (un 401 no prueba que no se transmitió)', async () => {
    const { AlpacaPaperBrokerAdapter } = await load('adapters/brokers/alpaca/alpacaPaperAdapter.ts');
    const f = (async () => new Response('', { status: 401 })) as any;
    const r = await new AlpacaPaperBrokerAdapter({ fetchFn: f }).submitOrder(intent, { apiKey: 'k', secretKey: 's', paper: true });
    expect(r.status).toBe('UNKNOWN');
  });
  t('D2 un timeout tras iniciar el POST no se reintenta: exactamente un POST', async () => {
    const { AlpacaPaperBrokerAdapter } = await load('adapters/brokers/alpaca/alpacaPaperAdapter.ts');
    let posts = 0; const f = (async () => { posts++; throw new Error('timeout'); }) as any;
    const r = await new AlpacaPaperBrokerAdapter({ fetchFn: f }).submitOrder(intent, { apiKey: 'k', secretKey: 's', paper: true });
    expect(r.status).toBe('UNKNOWN'); expect(posts).toBe(1);
  });
  t('H-11 la guarda de destinos bloquea hosts vivos, http y URL inválidas; admite los PAPER', async () => {
    const { assertPaperDestination } = await load('adapters/brokers/transmissionPolicy.ts');
    expect(() => assertPaperDestination('ALPACA', 'https://paper-api.alpaca.markets')).not.toThrow();
    for (const u of ['https://api.alpaca.markets', 'http://paper-api.alpaca.markets', 'no-es-url', 'https://paper-api.alpaca.markets.evil.com'])
      expect(() => assertPaperDestination('ALPACA', u)).toThrow(/no permitido|inválida/);
    expect(() => assertPaperDestination('IBKR', 'https://127.0.0.1:5000/v1/api')).toThrow();
    expect(() => assertPaperDestination('IBKR', 'https://127.0.0.1:5000/v1/api', { allowLoopback: true })).not.toThrow();
  });
  t('H-08 Webull sin credenciales no transmite ni usa un secreto por defecto', async () => {
    const { WebullPaperBrokerAdapter } = await load('adapters/brokers/webull/webullPaperAdapter.ts');
    let calls = 0; const f = (async () => { calls++; return new Response('{}', { status: 200 }); }) as any;
    const r = await new WebullPaperBrokerAdapter({ fetchFn: f }).submitOrder(intent, { apiKey: '', secretKey: '', paper: true });
    expect(r).toMatchObject({ status: 'REJECTED', reasonCode: 'NOT_SENT_CONFIG' }); expect(calls).toBe(0);
  });
  t('H-20 el Gateway IBKR sin URL configurada no transmite ni asume un gateway público', async () => {
    const { IbkrGatewayBrokerAdapter } = await load('adapters/brokers/ibkr/ibkrGatewayAdapter.ts');
    let calls = 0; const f = (async () => { calls++; return new Response('{}', { status: 200 }); }) as any;
    const r = await new IbkrGatewayBrokerAdapter({ fetchFn: f }).submitOrder(intent, { apiKey: 'k', secretKey: 's', paper: true });
    expect(r).toMatchObject({ status: 'REJECTED', reasonCode: 'NOT_SENT_CONFIG' }); expect(calls).toBe(0);
  });
  t('H-06 TWS sin precio límite no inventa 0.01 ni fabrica un identificador sin permId/orderId', async () => {
    const { IbkrTwsBrokerAdapter } = await load('adapters/brokers/ibkr/ibkrTwsBrokerAdapter.ts');
    const calls: string[] = [];
    const t1 = { read: async (a: string) => { calls.push(a); return {}; } };
    const noPrice = await new IbkrTwsBrokerAdapter({ transport: t1 } as any).submitOrder({ ...intent, limitPriceCents: null }, { apiKey: 'DU1', secretKey: '', paper: true });
    expect(noPrice).toMatchObject({ status: 'REJECTED', reasonCode: 'NOT_SENT_INVALID' }); expect(calls).toHaveLength(0);
    const noId = await new IbkrTwsBrokerAdapter({ transport: t1 } as any).submitOrder(intent, { apiKey: 'DU1', secretKey: '', paper: true });
    expect(noId.status).toBe('UNKNOWN'); expect(noId.brokerOrderId ?? null).toBeNull();
  });
  t('H-10/D3 un FILLED con otro brokerOrderId, cantidad mayor o sin precio no acredita prima', async () => {
    const { InMemoryF2ARepository } = await load('repositories/f2a/inMemoryF2aRepository.ts');
    const { OrderIntentService } = await load('services/f2a/orderIntentService.ts');
    const { OrderExecutionService } = await load('services/f2a/orderExecutionService.ts');
    for (const fill of [{ brokerOrderId: 'otro', filledQuantity: 1 }, { brokerOrderId: 'b-1', filledQuantity: 5 }, { brokerOrderId: 'b-1', filledQuantity: 1, filledAvgPriceCents: undefined }]) {
      const repo = new InMemoryF2ARepository();
      await repo.save({ id: ACCOUNT, userId: 'u', broker: 'IBKR', accountNumber: 'X', environment: 'PAPER', totalCashCents: 3_000_000, reservedCollateralCents: 0, availableFreeCashCents: 3_000_000, isActive: true, cashSource: 'BROKER' });
      const adapter: any = { brokerId: 'IBKR', getAccount: async () => ({}), preflightOrder: async () => ({ passed: true }), cancelOrder: async () => false,
        submitOrder: async (i: any) => ({ status: 'ACCEPTED', clientOrderId: i.clientOrderId, brokerOrderId: 'b-1' }),
        getOrderStatus: async (c: string) => ({ clientOrderId: c, status: 'FILLED', provenance: 'BROKER_RESPONSE', filledAvgPriceCents: 155, ...fill }) };
      const exec = new OrderExecutionService(repo, repo, repo, new Map<any, any>([['IBKR', adapter]]));
      const created = await new OrderIntentService(repo, repo, repo).createIntent({ clientOrderId: 'd3-1', accountId: ACCOUNT, broker: 'IBKR', strategyType: 'CASH_SECURED_PUT',
        symbol: 'AMD', optionSymbol: 'AMD301220P00150000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 15000, limitPriceCents: 420, orderType: 'LIMIT' } as any, 'u');
      await exec.submitOrder(created.intent.id, {} as any);
      const before = (await repo.getAccountCash(ACCOUNT)).totalCashCents;
      const r = await exec.reconcileOrder(created.intent.id, {} as any);
      expect((await repo.getAccountCash(ACCOUNT)).totalCashCents).toBe(before);
      expect(r.intent.status).toBe('ACCEPTED');
    }
  });
  t('P-1 la composición real mantiene cerradas las rutas que transmiten; las de solo lectura responden', async () => {
    const { createDefaultV2Router } = await load('bootstrapV2.ts');
    const express = (await import('express')).default; const request = (await import('supertest')).default;
    const app = express(); app.use(express.json()); app.use('/api/v2', createDefaultV2Router());
    const body = { credentials: { apiKey: 'k', secretKey: 's' } };
    for (const p of ['/api/v2/orders/intents/x/submit', '/api/v2/orders/intents/x/reconcile', '/api/v2/brokers/alpaca/orders', '/api/v2/brokers/webull/orders',
      '/api/v2/brokers/ibkr/orders', '/api/v2/orders/cc/orders', '/api/v2/orders/csp', '/api/v2/trading/reconcile/a']) {
      const res = await request(app).post(p).send(body);
      expect([p, res.status, res.body?.error?.code]).toEqual([p, 403, 'TRANSMISSION_DISABLED']);
    }
    expect((await request(app).get('/api/v2/health')).status).toBe(200);
  }, 30000);
  t('P-1 la compuerta distingue verificación de transmisión: detect-account no se bloquea, las rutas de órdenes sí', async () => {
    const { createTransmissionGate } = await load('routes/v2/transmissionGate.ts');
    const gate = createTransmissionGate(() => false);
    const run = (method: string, path: string) => { let blocked = false; gate({ method, path } as any, { status: () => ({ json: () => { blocked = true; } }) } as any, () => {}); return blocked; };
    expect(run('POST', '/brokers/webull/detect-account')).toBe(false);
    for (const b of ['alpaca', 'webull', 'ibkr']) {
      expect(run('POST', `/brokers/${b}/orders`)).toBe(true);
      expect(run('POST', `/brokers/${b}/orders/i1/reconcile`)).toBe(true);
    }
  });
  t('provenance BROKER_RESPONSE solo con respuesta del broker: un fallo local o sin respuesta no la lleva', async () => {
    const { classifySubmission } = await load('adapters/brokers/transmissionPolicy.ts');
    const refused = classifySubmission({ clientOrderId: 'c', error: Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }) });
    expect(refused.provenance).toBe('LOCAL');
    expect(classifySubmission({ clientOrderId: 'c', error: new Error('timeout') }).provenance).toBeUndefined();
    const { WebullPaperBrokerAdapter } = await load('adapters/brokers/webull/webullPaperAdapter.ts');
    const r = await new WebullPaperBrokerAdapter({ fetchFn: (async () => { throw new Error('no'); }) as any }).submitOrder(intent, {} as any);
    expect(r.reasonCode).toBe('NOT_SENT_CONFIG'); expect(r.provenance).toBe('LOCAL');
  });
  t('H-09 crear una intención nunca transmite aunque el cuerpo traiga autoSubmit, credenciales o identificadores de cliente', async () => {
    const { createDefaultV2Router } = await load('bootstrapV2.ts');
    const express = (await import('express')).default; const request = (await import('supertest')).default;
    const app = express(); app.use(express.json()); app.use('/api/v2', createDefaultV2Router());
    const res = await request(app).post('/api/v2/orders/intents').send({ clientOrderId: 'p1-1', accountId: ACCOUNT, broker: 'ALPACA', strategyType: 'CASH_SECURED_PUT',
      symbol: 'AAPL', optionSymbol: 'AAPL301220P00100000', orderAction: 'SELL_TO_OPEN', contractsCount: 1, strikeCents: 10000, limitPriceCents: 125, orderType: 'LIMIT',
      autoSubmit: true, clientIntentId: 'x', accountReference: ACCOUNT, credentials: { apiKey: 'k', secretKey: 's' } });
    expect(res.body.submission).toBeUndefined();
    expect(res.body?.data?.status ?? 'CREATED').toBe('CREATED');
  });
});
