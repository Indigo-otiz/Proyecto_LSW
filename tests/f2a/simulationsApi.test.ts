import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { SimulationService } from '../../projects/rest-api/options_api/src/services/f2a/simulationService.js';
import { SimulationController } from '../../projects/rest-api/options_api/src/controllers/f2a/simulationController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';

describe('API v2 - Simulations & Signals (F2A D04 Compliance)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;

  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22',
    broker: 'ALPACA',
    accountNumber: 'PA99887766',
    environment: 'PAPER',
    totalCashCents: 5000000, // $50,000.00
    reservedCollateralCents: 0,
    availableFreeCashCents: 5000000,
    isActive: true,
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    const intentService = new OrderIntentService(repo, repo, repo);
    const cashService = new CashService(repo, repo);
    const simService = new SimulationService(repo);

    const orderIntentController = new OrderIntentController(intentService);
    const cashController = new CashController(cashService);
    const simulationController = new SimulationController(simService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      simulationController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  it('POST /api/v2/simulations/calculate performs pure CSP calculation without side-effects', async () => {
    const res = await request(app)
      .post('/api/v2/simulations/calculate')
      .send({
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'TSLA',
        underlyingPriceCents: 25000, // $250.00
        strikeCents: 24000, // $240.00
        premiumPerShareCents: 550, // $5.50
        contractsCount: 2,
        daysToExpiration: 28,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.strategyType).toBe('CASH_SECURED_PUT');
    expect(res.body.data.requiredCollateralCents).toBe(4800000); // 240 * 100 * 2 = $48,000
    expect(res.body.data.grossPremiumCents).toBe(110000); // 5.50 * 100 * 2 = $1,100
    expect(res.body.data.breakEvenPriceCents).toBe(23450); // $234.50

    // VERIFY ZERO SIDE-EFFECTS: No orders created, no cash ledger impact
    const orders = await repo.listByAccount(testAccount.id);
    expect(orders.length).toBe(0);

    const cash = await repo.getAccountCash(testAccount.id);
    expect(cash?.totalCashCents).toBe(5000000); // Unchanged!
    expect(cash?.reservedCollateralCents).toBe(0); // Unchanged!
    expect(cash?.availableFreeCashCents).toBe(5000000); // Unchanged!

    const ledger = await repo.listLedgerEntries(testAccount.id);
    expect(ledger.length).toBe(0); // Cero movimientos contables
  });

  it('POST /api/v2/simulations/calculate performs pure Covered Call calculation', async () => {
    const res = await request(app)
      .post('/api/v2/simulations/calculate')
      .send({
        strategyType: 'COVERED_CALL',
        symbol: 'NVDA',
        underlyingPriceCents: 12000, // $120.00
        strikeCents: 13000, // $130.00
        premiumPerShareCents: 320, // $3.20
        contractsCount: 1,
        daysToExpiration: 35,
        sharesCostBasisCents: 11500, // $115.00
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.strategyType).toBe('COVERED_CALL');
    expect(res.body.data.requiredShares).toBe(100);
    expect(res.body.data.grossPremiumCents).toBe(32000); // $320.00
  });

  it('saves and retrieves immutable simulation snapshots on demand', async () => {
    // 1. Save Snapshot
    const saveRes = await request(app)
      .post('/api/v2/simulations')
      .send({
        strategyType: 'CASH_SECURED_PUT',
        symbol: 'AAPL',
        input: { strikeCents: 22000, premiumPerShareCents: 400 },
        result: { breakEvenPriceCents: 21600, returnOnCollateralBasisPoints: 181 },
        note: 'Simulación para compra de oportunidad con dip de mercado',
      });

    expect(saveRes.status).toBe(201);
    expect(saveRes.body.success).toBe(true);
    const snapshotId = saveRes.body.data.id;
    expect(snapshotId).toBeDefined();

    // 2. Fetch Snapshot by ID
    const getRes = await request(app).get(`/api/v2/simulations/${snapshotId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(snapshotId);
    expect(getRes.body.data.symbol).toBe('AAPL');
    expect(getRes.body.data.note).toContain('compra de oportunidad');

    // 3. List Snapshots
    const listRes = await request(app).get('/api/v2/simulations');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(1);
    expect(listRes.body.data.some((s: any) => s.id === snapshotId)).toBe(true);
  });
});
