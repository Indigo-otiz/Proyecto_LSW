// S-1 (P0): POST /seed-demo-accounts con un almacén inválido responde 400 y NO llega al servicio (0 escrituras).
import { describe, expect, it, vi } from 'vitest';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';

const res = () => { const r: any = { statusCode: 0, body: undefined }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };

describe('P0 controlador: carga demo con almacén inválido', () => {
  it.each(['REDIS', 'postgres_supabase', 'mongodb', 'null'])('datastore %j ⇒ 400 y el servicio no se invoca', async (datastore) => {
    const service = { seedDemoBrokerAccounts: vi.fn() };
    const r = res();
    await new BilateralAuthController(service as never).seedDemoAccounts({ body: { email: 'a@x.test', datastore }, headers: {} } as never, r);
    expect(r.statusCode).toBe(400);
    expect(service.seedDemoBrokerAccounts).not.toHaveBeenCalled();
  });
  it('un almacén válido sí llega al servicio', async () => {
    const service = { seedDemoBrokerAccounts: vi.fn(async () => ({ success: true, accounts: [], message: 'ok' })) };
    const r = res();
    await new BilateralAuthController(service as never).seedDemoAccounts({ body: { email: 'a@x.test', datastore: 'MONGODB' }, headers: {} } as never, r);
    expect(r.statusCode).toBe(200);
    expect(service.seedDemoBrokerAccounts).toHaveBeenCalledWith({ email: 'a@x.test', datastore: 'MONGODB' });
  });
});

describe('P0 controlador: limpieza de demos con almacén inválido (R-2)', () => {
  it.each([{ body: { datastore: 'REDIS' }, headers: {} }, { body: {}, headers: { 'x-datastore-mode': 'REDIS' } }, { body: { datastore: 'mongodb' }, headers: {} }])('%j ⇒ 400 y el servicio no se invoca', async (req) => {
    const service = { clearDefaultBrokerAccounts: vi.fn() };
    const r = res();
    await new BilateralAuthController(service as never).clearDefaultAccounts({ ...req, body: { email: 'a@x.test', ...req.body } } as never, r);
    expect(r.statusCode).toBe(400);
    expect(service.clearDefaultBrokerAccounts).not.toHaveBeenCalled();
  });
  it('sin indicar almacén usa el predeterminado válido', async () => {
    const service = { clearDefaultBrokerAccounts: vi.fn(async () => ({ success: true, message: 'ok' })) };
    const r = res();
    await new BilateralAuthController(service as never).clearDefaultAccounts({ body: { email: 'a@x.test' }, headers: {} } as never, r);
    expect(r.statusCode).toBe(200);
  });
});
