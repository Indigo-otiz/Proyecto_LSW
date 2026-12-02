import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { CcPortfolioService } from '../../projects/rest-api/options_api/src/services/f2a/ccPortfolioService.js';
import { CcPortfolioController } from '../../projects/rest-api/options_api/src/controllers/f2a/ccPortfolioController.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';
import type { BrokerAccountRecord } from '../../projects/rest-api/options_api/src/repositories/f2a/ports.js';

describe('R08: API Simulación Covered Call (CC) y Cartera/Caja (Autor: Cervantes Jiménez Óscar Gustavo)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let service: CcPortfolioService;

  const testAccount: BrokerAccountRecord = {
    id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    userId: 'user-tavo127-cervantes',
    broker: 'ALPACA',
    accountNumber: 'PA11223344',
    environment: 'PAPER',
    totalCashCents: 5000000, // $50,000.00
    reservedCollateralCents: 1000000, // $10,000.00
    availableFreeCashCents: 4000000, // $40,000.00
    isActive: true,
  };

  beforeEach(async () => {
    repo = new InMemoryF2ARepository();
    await repo.save(testAccount);

    service = new CcPortfolioService(repo, repo, repo, repo);

    const ccPortfolioController = new CcPortfolioController(service);
    const orderIntentService = new OrderIntentService(repo, repo, repo);
    const cashService = new CashService(repo, repo);
    const orderIntentController = new OrderIntentController(orderIntentService);
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      ccPortfolioController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  describe('API Simulación Cuantitativa Covered Call (/api/v2/cc)', () => {
    it('calcula analíticamente métricas de CC con precisión y requerimiento de acciones', async () => {
      const res = await request(app)
        .post('/api/v2/cc/calculate')
        .send({
          strategyType: 'COVERED_CALL',
          symbol: 'NVDA',
          underlyingPriceCents: 12000, // $120.00
          strikeCents: 13000, // $130.00
          sharesCostBasisCents: 11500, // $115.00
          daysToExpiration: 30,
          contractsCount: 2,
          premiumPerShareCents: 450, // $4.50
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      const d = res.body.data;

      // 2 contratos * 100 = 200 acciones
      expect(d.requiredShares).toBe(200);
      // Prima total: $4.50 * 200 = $900.00 (90,000 cents)
      expect(d.grossPremiumCents).toBe(90000);
      // Break-even: $115.00 - $4.50 = $110.50 (11,050 cents)
      expect(d.breakEvenPriceCents).toBe(11050);
      // Flat return: 391 basis points = 3.91%
      expect(d.flatReturnBasisPoints).toBe(391);
      // Retorno máximo si es asignado: 1696 basis points = 16.96%
      expect(d.maxReturnIfAssignedBasisPoints).toBe(1696);
      // Retorno anualizado máximo: ~20635 bps
      expect(d.annualizedMaxReturnBasisPoints).toBe(20635);
    });

    it('persiste snapshots inmutables de simulación CC y los consulta por ID y propietario', async () => {
      const createRes = await request(app)
        .post('/api/v2/cc/snapshots')
        .send({
          ownerRef: 'user-tavo127-cervantes',
          note: 'Escenario alcista moderado con cobertura completa',
          input: {
            strategyType: 'COVERED_CALL',
            symbol: 'NVDA',
            underlyingPriceCents: 12000,
            strikeCents: 13000,
            sharesCostBasisCents: 11500,
            daysToExpiration: 30,
            contractsCount: 2,
            premiumPerShareCents: 450,
          },
        });

      expect(createRes.status).toBe(201);
      const snap = createRes.body.data;
      expect(snap.id).toBeDefined();
      expect(snap.strategyType).toBe('COVERED_CALL');
      expect(snap.ownerRef).toBe('user-tavo127-cervantes');

      // Consultar por ID
      const getRes = await request(app).get(`/api/v2/cc/snapshots/${snap.id}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.data.id).toBe(snap.id);
      expect(getRes.body.data.result.requiredShares).toBe(200);

      // Listar por propietario
      const ownerRes = await request(app).get('/api/v2/cc/snapshots/owner/user-tavo127-cervantes');
      expect(ownerRes.status).toBe(200);
      expect(Array.isArray(ownerRes.body.data)).toBe(true);
      expect(ownerRes.body.data.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('API Cartera y Ledger de Caja (/api/v2/portfolio)', () => {
    it('declara que intenciones no acreditan holdings broker', async () => {
      const res = await request(app).get(`/api/v2/portfolio/positions/${testAccount.id}`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.provenance).toEqual({ recordKind: 'ORDER_INTENTS', source: 'PLATFORM_ORDER_JOURNAL', includesUnderlyingHoldings: false, brokerHoldingsVerified: false });
    });

    it('obtiene el resumen consolidado de balance y tasa de utilización de colateral', async () => {
      const res = await request(app).get(`/api/v2/portfolio/summary/${testAccount.id}`);
      expect(res.status).toBe(200);
      const d = res.body.data;
      expect(d.accountId).toBe(testAccount.id);
      expect(d.totalCashCents).toBe(5000000);
      expect(d.reservedCollateralCents).toBe(1000000);
      expect(d.availableFreeCashCents).toBe(4000000);
      // Tasa de utilización: 1,000,000 / 5,000,000 = 20.00% = 2000 bps
      expect(d.utilizationRateBasisPoints).toBe(2000);
    });

    it('permite depósitos paper, acredita efectivo y crea movimiento inmutable en el ledger', async () => {
      const depositRes = await request(app)
        .post('/api/v2/portfolio/deposit')
        .send({
          accountId: testAccount.id,
          amountCents: 2500000, // $25,000.00
          description: 'Aporte de capital de prueba inicial',
        });

      expect(depositRes.status).toBe(200);
      expect(depositRes.body.data.creditedAmountCents).toBe(2500000);
      expect(depositRes.body.data.newTotalCashCents).toBe(7500000); // 50,000 + 25,000

      // Consultar historial del ledger
      const ledgerRes = await request(app).get(`/api/v2/portfolio/ledger/${testAccount.id}`);
      expect(ledgerRes.status).toBe(200);
      expect(Array.isArray(ledgerRes.body.data)).toBe(true);
      const depositEntry = ledgerRes.body.data.find(
        (e: any) => e.movementType === 'DEPOSIT_CASH'
      );
      expect(depositEntry).toBeDefined();
      expect(depositEntry.amountCents).toBe(2500000);
      expect(depositEntry.balanceAfterCents).toBe(7500000);
    });
  });
});
