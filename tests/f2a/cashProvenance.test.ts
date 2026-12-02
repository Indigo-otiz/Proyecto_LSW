import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { CashService, cashCentsFromStored } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { createCashRouter } from '../../projects/rest-api/options_api/src/routes/f2a/cashRoutes.js';

/**
 * v2-backend-cash-provenance (fase 1): cuenta inexistente = 404, cero distinto de ausente, procedencia explícita
 * y sin saldos sintéticos presentados como efectivo. Nivel L0: dobles, sin red ni credenciales.
 * Sustituye a `cashFallbackCharacterization.test.ts`, que afirmaba el comportamiento defectuoso (25 000 USD por defecto).
 */
let dbAccount: Record<string, unknown> | null = null;
vi.mock('../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.js', () => ({
  DualDatabaseManager: { getInstance: () => ({ getBrokerAccountById: async () => dbAccount }) },
}));

const dbRow = (totalCashUSD: number | undefined) => ({
  id: 'db-acc-1', broker: 'IBKR_GATEWAY', accountNumber: 'DU123', alias: 'x', environment: 'PAPER', totalCashUSD,
});
async function summaryFor(totalCashUSD: number | undefined) {
  dbAccount = dbRow(totalCashUSD);
  const repo = new InMemoryF2ARepository();
  return new CashService(repo, repo).getAccountCashSummary('db-acc-1');
}
const DEMO = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

describe('Cero distinto de ausente', () => {
  it('saldo 0 almacenado -> se informa 0 (no un importe por defecto)', async () => {
    const s = await summaryFor(0);
    expect(s?.totalCashCents).toBe(0);
    expect(s?.availableFreeCashCents).toBe(0);
  });
  it('saldo ausente -> 0 con procedencia DEFAULT (nunca 25 000 ni efectivo del broker)', async () => {
    const s = await summaryFor(undefined);
    expect(s?.totalCashCents).toBe(0);
    expect(s?.cashSource).toBe('DEFAULT');
  });
  it('saldo real almacenado -> se respeta, sin presentarlo como efectivo del broker', async () => {
    const s = await summaryFor(1234.56);
    expect(s?.totalCashCents).toBe(123_456);
    expect(s?.cashSource).not.toBe('BROKER');
  });
  it('cashCentsFromStored: valores no numéricos o negativos no inventan capital', () => {
    for (const v of [undefined, null, NaN, -5, '25000', Infinity]) expect(cashCentsFromStored(v)).toBe(0);
    expect(cashCentsFromStored(0)).toBe(0);
    expect(cashCentsFromStored(10.015)).toBe(1002);
  });
});

describe('Procedencia del efectivo', () => {
  it('una cuenta del repositorio sin procedencia declarada se informa como DEFAULT', async () => {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: DEMO, userId: 'u', broker: 'ALPACA', accountNumber: 'X', environment: 'PAPER', totalCashCents: 500, reservedCollateralCents: 0, availableFreeCashCents: 500, isActive: true });
    expect((await new CashService(repo, repo).getAccountCashSummary(DEMO))?.cashSource).toBe('DEFAULT');
  });
  it('una procedencia declarada (PLATFORM_LEDGER o BROKER) se conserva', async () => {
    const repo = new InMemoryF2ARepository();
    for (const [i, src] of (['PLATFORM_LEDGER', 'BROKER'] as const).entries()) {
      const id = `00000000-0000-4000-8000-00000000000${i + 1}`;
      await repo.save({ id, userId: 'u', broker: 'ALPACA', accountNumber: `X${i}`, environment: 'PAPER', totalCashCents: 1, reservedCollateralCents: 0, availableFreeCashCents: 1, isActive: true, cashSource: src });
      expect((await new CashService(repo, repo).getAccountCashSummary(id))?.cashSource).toBe(src);
    }
  });
});

describe('Cuenta inexistente = 404 (sin cuenta de demostración sustituta)', () => {
  async function app() {
    const repo = new InMemoryF2ARepository();
    await repo.save({ id: DEMO, userId: 'u', broker: 'ALPACA', accountNumber: 'X', environment: 'PAPER', totalCashCents: 500, reservedCollateralCents: 0, availableFreeCashCents: 500, isActive: true });
    dbAccount = null;
    const a = express();
    a.use('/accounts', createCashRouter(new CashController(new CashService(repo, repo))));
    return a;
  }
  it('saldo de una cuenta que no existe -> 404 ACCOUNT_NOT_FOUND', async () => {
    const res = await request(await app()).get('/accounts/no-existe/cash');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ACCOUNT_NOT_FOUND');
  });
  it('libro de una cuenta que no existe -> 404 (no el libro de la cuenta de demostración)', async () => {
    const res = await request(await app()).get('/accounts/no-existe/ledger');
    expect(res.status).toBe(404);
  });
  it('una cuenta existente sigue respondiendo con su saldo y procedencia', async () => {
    const res = await request(await app()).get(`/accounts/${DEMO}/cash`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ accountId: DEMO, totalCashCents: 500, cashSource: 'DEFAULT' });
    expect((await request(await app()).get(`/accounts/${DEMO}/ledger`)).body.data).toEqual([]);
  });
});

describe('Sin saldos sintéticos en la persistencia', () => {
  const src = readFileSync(new URL('../../projects/rest-api/options_api/src/persistence/dualDatabaseManager.ts', import.meta.url), 'utf8');
  it('no quedan mínimos sintéticos ni importes por defecto inventados', () => {
    expect(src).not.toMatch(/Math\.max\(cashFromDb/);
    expect(src).not.toContain('995209.11');
    expect(src).not.toMatch(/\|\| 25000/);
    expect(src).not.toMatch(/\?\? 25000/);
    expect(src).not.toMatch(/total_cash_cents \|\| 2500000/);
  });
  it('las cuentas sembradas de demostración declaran procedencia DEFAULT', () => {
    const seeds = [...src.matchAll(/alias: '[^']*(?:Trading|OpenAPI|Port 4002|Demo)[^']*', environment: 'PAPER', totalCashUSD: \d+[^}]*\}/g)];
    // P0: las 3 cuentas por defecto del login ya no existen; quedan solo las 3 demos explícitas (opt-in).
    expect(seeds).toHaveLength(3);
    for (const m of seeds) expect(m[0]).toContain("cashSource: 'DEFAULT'");
  });
});

describe('colateral para transmisión PAPER exige saldo verificado (fase 2)', () => {
  const account = (cashSource?: 'BROKER' | 'PLATFORM_LEDGER' | 'DEFAULT') => ({
    id: 'acc-1', userId: 'u1', broker: 'ALPACA' as const, accountNumber: 'PA-1', environment: 'PAPER' as const,
    totalCashCents: 5_000_000, reservedCollateralCents: 0, availableFreeCashCents: 5_000_000, isActive: true,
    ...(cashSource ? { cashSource } : {}),
  });

  it('solo BROKER aprueba; DEFAULT, libro interno y ausente no', async () => {
    const { isCollateralApprovedForTransmission } = await import('../../projects/rest-api/options_api/src/services/f2a/cashService.js');
    expect(isCollateralApprovedForTransmission('BROKER')).toBe(true);
    for (const s of ['DEFAULT', 'PLATFORM_LEDGER', undefined] as const) expect(isCollateralApprovedForTransmission(s)).toBe(false);
  });

  it('submitOrder con colateral rechaza una cuenta DEFAULT antes de tocar el broker, y la acepta tras applyVerifiedBalance', async () => {
    const { InMemoryF2ARepository } = await import('../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js');
    const { CashService } = await import('../../projects/rest-api/options_api/src/services/f2a/cashService.js');
    const { OrderExecutionService, CollateralNotVerifiedError } = await import('../../projects/rest-api/options_api/src/services/f2a/orderExecutionService.js');
    const repo = new InMemoryF2ARepository();
    await repo.save(account('DEFAULT'));
    await repo.create({
      id: 'i1', clientOrderId: 'c1', ownerRef: 'u1', accountId: 'acc-1', broker: 'ALPACA', status: 'CREATED',
      requiredCollateralCents: 1_000_000, strategyType: 'CASH_SECURED_PUT', orderAction: 'SELL_TO_OPEN',
    } as any);
    const adapter = { brokerId: 'ALPACA', preflightOrder: vi.fn(async () => ({ passed: false, details: 'x' })), submitOrder: vi.fn() } as any;
    const exec = new OrderExecutionService(repo, repo, repo, new Map([['ALPACA', adapter]]) as any);
    await expect(exec.submitOrder('i1', { apiKey: 'k', secretKey: 's', paper: true })).rejects.toBeInstanceOf(CollateralNotVerifiedError);
    expect(adapter.preflightOrder).not.toHaveBeenCalled();
    expect(adapter.submitOrder).not.toHaveBeenCalled();

    // Un saldo verificado por una lectura del broker promueve la cuenta; el colateral ya reservado se conserva.
    const cash = new CashService(repo, repo);
    expect(await cash.applyVerifiedBalance('acc-1', 7_000_000)).toBe(true);
    expect((await cash.getAccountCashSummary('acc-1'))).toMatchObject({ cashSource: 'BROKER', totalCashCents: 7_000_000 });
    await exec.submitOrder('i1', { apiKey: 'k', secretKey: 's', paper: true });
    expect(adapter.preflightOrder).toHaveBeenCalledTimes(1); // ahora sí llega al preflight del broker
  });

  it('un saldo cero verificado es válido (cero confirmado ≠ ausente) y valores inválidos no promueven', async () => {
    const { InMemoryF2ARepository } = await import('../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js');
    const { CashService } = await import('../../projects/rest-api/options_api/src/services/f2a/cashService.js');
    const repo = new InMemoryF2ARepository();
    await repo.save(account('DEFAULT'));
    const cash = new CashService(repo, repo);
    expect(await cash.applyVerifiedBalance('acc-1', -1)).toBe(false);
    expect(await cash.applyVerifiedBalance('acc-1', Number.NaN)).toBe(false);
    expect(await cash.applyVerifiedBalance('missing', 100)).toBe(false);
    expect((await cash.getAccountCashSummary('acc-1'))?.cashSource).toBe('DEFAULT');
    expect(await cash.applyVerifiedBalance('acc-1', 0)).toBe(true);
    expect(await cash.getAccountCashSummary('acc-1')).toMatchObject({ cashSource: 'BROKER', totalCashCents: 0 });
  });
});
