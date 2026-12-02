import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import type { BrokerAdapterPort, BrokerAccountSnapshot, BrokerCredentials } from '@sixseven/contracts';
import {
  AccountVerificationService, classifyVerificationError, type VerificationRecord,
} from '../../projects/rest-api/options_api/src/services/brokers/accountVerificationService.js';
import { AccountVerificationController } from '../../projects/rest-api/options_api/src/controllers/f2a/accountVerificationController.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';
import { issueAccessToken } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { createTransmissionGate } from '../../projects/rest-api/options_api/src/routes/v2/transmissionGate.js';
import { IbkrUnifiedBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js';

// DOBLES: ningún broker real, ninguna credencial real. La verificación real exige autorización aparte (PAPER, lectura).
const snap = (accountNumber: string, over: Partial<BrokerAccountSnapshot> = {}): BrokerAccountSnapshot => ({
  accountId: `id-${accountNumber}`, accountNumber, status: 'ACTIVE', currency: 'USD', cashCents: 1_234_500,
  buyingPowerCents: 2_469_000, optionsTradingLevel: 3, tradingBlocked: false, transfersBlocked: false, ...over,
});

function adapterDouble(getAccount: (c: BrokerCredentials) => Promise<BrokerAccountSnapshot>, id: 'ALPACA' | 'WEBULL' | 'IBKR' = 'ALPACA') {
  const fail = vi.fn(async () => { throw new Error('la verificación no debe transmitir'); });
  return { brokerId: id, getAccount: vi.fn(getAccount), preflightOrder: fail, submitOrder: fail, getOrderStatus: fail, cancelOrder: fail } as unknown as BrokerAdapterPort & { getAccount: ReturnType<typeof vi.fn>; submitOrder: ReturnType<typeof vi.fn> };
}

// Persistencia doble con dos usuarios; solo el dueño resuelve su cuenta y sus llaves.
function persistenceDouble() {
  const owners: Record<string, { email: string; broker: string; accountNumber: string; apiKey: string }> = {
    'acc-a': { email: 'a@x.com', broker: 'ALPACA', accountNumber: 'PA-AAA', apiKey: 'KEY_A' },
    'acc-b': { email: 'b@x.com', broker: 'ALPACA', accountNumber: 'PA-BBB', apiKey: 'KEY_B' },
    'acc-i': { email: 'a@x.com', broker: 'IBKR', accountNumber: 'DU111', apiKey: 'DU111' },
  };
  const saved = new Map<string, VerificationRecord>();
  return {
    saved,
    resolveAccountCredentials: vi.fn(async (p: { email: string; accountId: string }) => {
      const o = owners[p.accountId];
      if (!o || o.email !== p.email) return { ok: false as const, reason: 'ACCOUNT_NOT_OWNED' as const };
      return { ok: true as const, accountId: p.accountId, accountNumber: o.accountNumber, broker: o.broker, credentials: { apiKey: o.apiKey, secretKey: 'SEC' } };
    }),
    saveAccountVerification: vi.fn(async (p: { accountId: string; record: VerificationRecord }) => { saved.set(p.accountId, p.record); return true; }),
    getAccountVerification: vi.fn(async (p: { email: string; accountId: string }) => (owners[p.accountId]?.email === p.email ? saved.get(p.accountId) ?? null : null)),
  };
}

function build(over: { alpaca?: ReturnType<typeof adapterDouble>; tws?: any; gateway?: any } = {}) {
  const persistence = persistenceDouble();
  const alpaca = over.alpaca ?? adapterDouble(async (c) => snap(c.apiKey === 'KEY_A' ? 'PA-AAA' : 'PA-BBB'));
  const tws = over.tws ?? adapterDouble(async () => snap('DU111'), 'IBKR');
  const gateway = over.gateway ?? adapterDouble(async () => snap('DU111'), 'IBKR');
  const service = new AccountVerificationService({
    persistence,
    adapters: { ALPACA: alpaca, WEBULL: adapterDouble(async () => snap('X'), 'WEBULL'), IBKR: new IbkrUnifiedBrokerAdapter({ twsAdapter: tws, gatewayAdapter: gateway }) },
    now: () => new Date('2026-11-11T12:00:00Z'), proofSource: 'TEST_DOUBLE',
  });
  return { service, persistence, alpaca, tws, gateway };
}

describe('AccountVerificationService (solo lectura)', () => {
  it('verifica: confirma identidad, devuelve saldo y poder de compra y guarda el registro', async () => {
    const { service, persistence, alpaca } = build();
    const r = await service.verify({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(r).toMatchObject({
      status: 'VERIFIED', identityConfirmed: true, brokerAccountNumber: 'PA-AAA', channel: null,
      balances: { currency: 'USD', cashCents: 1_234_500, buyingPowerCents: 2_469_000 },
      proof: { source: 'TEST_DOUBLE', operation: 'getAccount' },
    });
    expect(persistence.saved.get('acc-a')?.status).toBe('VERIFIED');
    expect(alpaca.getAccount).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'KEY_A', paper: true }));
    expect(alpaca.submitOrder).not.toHaveBeenCalled(); // jamás transmite
  });

  it('dos usuarios: B no verifica ni obtiene datos de la cuenta de A, y no se llama al broker', async () => {
    const { service, alpaca, persistence } = build();
    const r = await service.verify({ email: 'b@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(r).toEqual({ status: 'FAILED', reasonCode: 'ACCOUNT_NOT_OWNED' });
    expect(alpaca.getAccount).not.toHaveBeenCalled();
    expect(persistence.saved.size).toBe(0);
    const b = await service.verify({ email: 'b@x.com', accountId: 'acc-b', datastore: 'POSTGRES_SUPABASE' });
    expect(b).toMatchObject({ status: 'VERIFIED', brokerAccountNumber: 'PA-BBB' });
    expect(alpaca.getAccount).toHaveBeenLastCalledWith(expect.objectContaining({ apiKey: 'KEY_B' })); // nunca las llaves de A
  });

  it('identidad distinta a la guardada: FAILED/IDENTITY_MISMATCH, sin saldos', async () => {
    const { service } = build({ alpaca: adapterDouble(async () => snap('PA-OTRA')) });
    const r = await service.verify({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' }) as VerificationRecord;
    expect(r).toMatchObject({ status: 'FAILED', reasonCode: 'IDENTITY_MISMATCH', identityConfirmed: false });
    expect(r.balances).toBeUndefined();
  });

  it('un fallo reemplaza una verificación previa exitosa y no filtra el texto del broker', async () => {
    const { service, persistence } = build();
    await service.verify({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    const { service: failing, persistence: p2 } = build({ alpaca: adapterDouble(async () => { throw new Error('Alpaca getAccount error (401): {"message":"forbidden KEY_A"}'); }) });
    const r = await failing.verify({ email: 'a@x.com', accountId: 'acc-a', datastore: 'POSTGRES_SUPABASE' });
    expect(r).toMatchObject({ status: 'FAILED', reasonCode: 'AUTH_REJECTED' });
    expect(JSON.stringify(r)).not.toContain('KEY_A');
    expect(p2.saved.get('acc-a')?.status).toBe('FAILED');
    expect(persistence.saved.get('acc-a')?.status).toBe('VERIFIED'); // es otra instancia; la primera conserva lo suyo
  });

  it('clasifica errores sin copiar texto', () => {
    expect(classifyVerificationError(new Error('x (403) y'))).toBe('AUTH_REJECTED');
    expect(classifyVerificationError(new Error('connect ECONNREFUSED 127.0.0.1:7497'))).toBe('UNREACHABLE');
    expect(classifyVerificationError(new Error('IBKR getAccount: respuesta incompleta, la cuenta no se considera verificada'))).toBe('INVALID_RESPONSE');
    expect(classifyVerificationError(new Error('boom'))).toBe('VERIFICATION_FAILED');
  });

  it('IBKR: el canal es obligatorio y TWS y Gateway no se mezclan', async () => {
    const { service, tws, gateway } = build();
    expect(await service.verify({ email: 'a@x.com', accountId: 'acc-i', datastore: 'POSTGRES_SUPABASE' })).toEqual({ status: 'FAILED', reasonCode: 'IBKR_CHANNEL_REQUIRED' });
    expect(tws.getAccount).not.toHaveBeenCalled();
    expect(gateway.getAccount).not.toHaveBeenCalled();

    const viaTws = await service.verify({ email: 'a@x.com', accountId: 'acc-i', datastore: 'POSTGRES_SUPABASE', channel: 'TWS' });
    expect(viaTws).toMatchObject({ status: 'VERIFIED', channel: 'TWS' });
    expect(tws.getAccount).toHaveBeenCalledTimes(1);
    expect(gateway.getAccount).not.toHaveBeenCalled();

    const viaGw = await service.verify({ email: 'a@x.com', accountId: 'acc-i', datastore: 'POSTGRES_SUPABASE', channel: 'GATEWAY' });
    expect(viaGw).toMatchObject({ status: 'VERIFIED', channel: 'GATEWAY' });
    expect(gateway.getAccount).toHaveBeenCalledTimes(1);
    expect(tws.getAccount).toHaveBeenCalledTimes(1);
  });

  it('un canal que falla no cae al otro canal', async () => {
    const down = adapterDouble(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:7497'); }, 'IBKR');
    const { service, gateway } = build({ tws: down });
    const r = await service.verify({ email: 'a@x.com', accountId: 'acc-i', datastore: 'POSTGRES_SUPABASE', channel: 'TWS' });
    expect(r).toMatchObject({ status: 'FAILED', reasonCode: 'UNREACHABLE', channel: 'TWS' });
    expect(gateway.getAccount).not.toHaveBeenCalled();
  });
});

describe('rutas de verificación: identidad por token y compuerta P-1 cerrada', () => {
  const KEY = 'synthetic-session-signing-key-001';
  function app() {
    const { service } = build();
    const a = express();
    a.use(express.json());
    a.use(createTransmissionGate(() => false)); // P-1 cerrada, como en la composición real
    a.use('/auth', createAuthRouter(new Proxy({}, { get: () => (_q: unknown, r: any) => r.status(204).end() }) as any, KEY, new AccountVerificationController(service)));
    return a;
  }

  it('verificar NO es transmisión: pasa con la compuerta cerrada y exige token del dueño', async () => {
    const server = app();
    const tokenA = issueAccessToken('a@x.com', KEY);
    const tokenB = issueAccessToken('b@x.com', KEY);
    expect((await request(server).post('/auth/accounts/acc-a/verify')).status).toBe(401);
    const ok = await request(server).post('/auth/accounts/acc-a/verify').set('Authorization', `Bearer ${tokenA}`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'VERIFIED', identityConfirmed: true });
    // B con su propio token no puede verificar la cuenta de A.
    const other = await request(server).post('/auth/accounts/acc-a/verify').set('Authorization', `Bearer ${tokenB}`).send({});
    expect(other.status).toBe(404);
    // Fuera del ámbito autorizado: la última verificación de A tampoco es visible para B.
    const last = await request(server).get('/auth/accounts/acc-a/verification').set('Authorization', `Bearer ${tokenB}`);
    expect(last.body.data).toEqual({ status: 'NOT_VERIFIED' });
  });

  it('IBKR sin canal responde 400 y canal inválido 400; la compuerta sigue bloqueando las órdenes', async () => {
    const server = app();
    const t = issueAccessToken('a@x.com', KEY);
    expect((await request(server).post('/auth/accounts/acc-i/verify').set('Authorization', `Bearer ${t}`).send({})).status).toBe(400);
    expect((await request(server).post('/auth/accounts/acc-i/verify').set('Authorization', `Bearer ${t}`).send({ channel: 'AUTO' })).status).toBe(400);
    const g = await request(server).post('/auth/accounts/acc-i/verify').set('Authorization', `Bearer ${t}`).send({ channel: 'TWS' });
    expect(g.body.data.status).toBe('VERIFIED');
    expect((await request(server).post('/brokers/alpaca/orders')).status).toBe(403);
  });
});
