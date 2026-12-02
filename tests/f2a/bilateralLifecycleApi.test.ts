import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../projects/rest-api/options_api/src/app.js';
import { parseConfiguration } from '../../projects/rest-api/options_api/src/config/configuration.js';
import { createHealthService } from '../../projects/rest-api/options_api/src/services/healthService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { BilateralAuthService } from '../../projects/rest-api/options_api/src/services/f2a/bilateralAuthService.js';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';
import { OptionLifecycleService } from '../../projects/rest-api/options_api/src/services/f2a/optionLifecycleService.js';
import { OptionLifecycleController } from '../../projects/rest-api/options_api/src/controllers/f2a/optionLifecycleController.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { CashService } from '../../projects/rest-api/options_api/src/services/f2a/cashService.js';
import { CashController } from '../../projects/rest-api/options_api/src/controllers/f2a/cashController.js';
import { createV2Router } from '../../projects/rest-api/options_api/src/routes/v2/index.js';

describe('R06: API Autenticación Bilateral & Ciclo de Vida / Asignación (Autor: Rodriguez Luis Alberto)', () => {
  let app: ReturnType<typeof createApp>;
  let repo: InMemoryF2ARepository;
  let authService: BilateralAuthService;
  let lifecycleService: OptionLifecycleService;

  beforeEach(() => {
    repo = new InMemoryF2ARepository();
    authService = new BilateralAuthService(repo);
    lifecycleService = new OptionLifecycleService(repo);

    const authController = new BilateralAuthController(authService);
    const lifecycleController = new OptionLifecycleController(lifecycleService);

    const orderIntentService = new OrderIntentService(repo, repo, repo);
    const cashService = new CashService(repo, repo);
    const orderIntentController = new OrderIntentController(orderIntentService);
    const cashController = new CashController(cashService);

    const v2Router = createV2Router({
      orderIntentController,
      cashController,
      authController,
      lifecycleController,
    });

    const config = parseConfiguration({});
    app = createApp(config, {
      healthService: createHealthService(),
      v2Router,
      logger: { log: () => {} },
    });
  });

  describe('API Autenticación Bilateral (/api/v2/auth)', () => {
    it('emite una nueva sesión bilateral con token criptográfico válido', async () => {
      const res = await request(app)
        .post('/api/v2/auth/bilateral')
        .send({
          traderId: 'trader-student-luis',
          secretPassphrase: 'superSecretLabKey2026',
          preferredBroker: 'WEBULL_PAPER',
        });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('success');
      expect(res.body.data.sessionId).toBeDefined();
      expect(res.body.data.bilateralToken).toBeDefined();
      expect(res.body.data.traderId).toBe('trader-student-luis');
      expect(res.body.data.isActive).toBe(true);
      expect(res.body.data.allowedBrokers).toContain('WEBULL_PAPER');
    });

    it('verifica una sesión bilateral activa y rechaza tokens incorrectos', async () => {
      // 1. Crear sesión
      const createRes = await request(app)
        .post('/api/v2/auth/bilateral')
        .send({
          traderId: 'trader-student-luis',
          secretPassphrase: 'validSecretPassword',
        });
      const { sessionId, bilateralToken } = createRes.body.data;

      // 2. Verificar token correcto
      const validRes = await request(app)
        .post('/api/v2/auth/verify')
        .send({ sessionId, token: bilateralToken });
      expect(validRes.status).toBe(200);
      expect(validRes.body.data.sessionId).toBe(sessionId);

      // 3. Verificar token incorrecto
      const invalidRes = await request(app)
        .post('/api/v2/auth/verify')
        .send({ sessionId, token: 'fakeToken1234567890abcdef' });
      expect(invalidRes.status).toBe(401);
      expect(invalidRes.body.error.code).toBe('AUTH_FAILED');
      expect(invalidRes.body.error.reason).toBe('TOKEN_INVALIDO');
    });

    it('permite revocar una sesión bilateral y previene reutilización', async () => {
      const createRes = await request(app)
        .post('/api/v2/auth/bilateral')
        .send({
          traderId: 'trader-student-luis',
          secretPassphrase: 'passphraseForRevoke',
        });
      const { sessionId, bilateralToken } = createRes.body.data;

      // Revocar
      const deleteRes = await request(app).delete(`/api/v2/auth/sessions/${sessionId}`);
      expect(deleteRes.status).toBe(200);

      // Comprobar que verify ahora rechaza por revocada
      const verifyRes = await request(app)
        .post('/api/v2/auth/verify')
        .send({ sessionId, token: bilateralToken });
      expect(verifyRes.status).toBe(401);
      expect(verifyRes.body.error.reason).toBe('SESION_REVOCADA');
    });
  });

  describe('API Ciclo de Vida y Asignación (/api/v2/lifecycle)', () => {
    it('evalúa asignación de Cash-Secured Put ITM amortizando el costo base con la prima', async () => {
      // Strike $210 (21000 cents), Spot $200 (20000 cents), 1 contract (100 shares), Premium $3.50/share = 35000 cents total
      const res = await request(app)
        .post('/api/v2/lifecycle/evaluate')
        .send({
          strategyType: 'CASH_SECURED_PUT',
          occSymbol: 'AAPL261120P00210000',
          strikePriceCents: 21000,
          spotPriceCents: 20000,
          contractsCount: 1,
          netPremiumReceivedCents: 35000,
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.isAssigned).toBe(true);
      expect(data.eventType).toBe('ASSIGNED_STOCK');
      expect(data.sharesTransferred).toBe(100);
      expect(data.totalCashExchangedCents).toBe(2100000); // $21,000.00
      // Costo base amortizado: ($21,000 - $350) / 100 = $206.50
      expect(data.effectiveCostBasisPerShareCents).toBe(20650);
    });

    it('evalúa expiración sin valor de Cash-Secured Put OTM reteniendo 100% de prima', async () => {
      // Strike $210 (21000 cents), Spot $220 (22000 cents)
      const res = await request(app)
        .post('/api/v2/lifecycle/evaluate')
        .send({
          strategyType: 'CASH_SECURED_PUT',
          occSymbol: 'AAPL261120P00210000',
          strikePriceCents: 21000,
          spotPriceCents: 22000,
          contractsCount: 1,
          netPremiumReceivedCents: 35000,
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.isAssigned).toBe(false);
      expect(data.eventType).toBe('EXPIRED_WORTHLESS');
      expect(data.sharesTransferred).toBe(0);
      expect(data.realizedPnlCents).toBe(35000); // $350.00 retenido 100%
    });

    it('evalúa asignación de Covered Call ITM con ganancia realizada de capital + prima', async () => {
      // Strike $210 (21000 cents), Cost basis $205 (20500 cents), Spot $230 (23000 cents), Premium $4.00/share = 40000 cents
      const res = await request(app)
        .post('/api/v2/lifecycle/evaluate')
        .send({
          strategyType: 'COVERED_CALL',
          occSymbol: 'AAPL261120C00210000',
          strikePriceCents: 21000,
          spotPriceCents: 23000,
          contractsCount: 1,
          stockInitialCostBasisCents: 20500,
          netPremiumReceivedCents: 40000,
        });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.isAssigned).toBe(true);
      expect(data.eventType).toBe('ASSIGNED_STOCK');
      expect(data.sharesTransferred).toBe(100);
      // Ganancia realizada: (21000 - 20500 + 400) * 100 = 900 * 100 = 90000 cents ($900.00)
      expect(data.realizedPnlCents).toBe(90000);
    });

    it('registra formalmente el evento de asignación en el repositorio inmutable', async () => {
      const res = await request(app)
        .post('/api/v2/lifecycle/assign')
        .send({
          orderIntentId: 'int-test-12345',
          strategyType: 'CASH_SECURED_PUT',
          occSymbol: 'AAPL261120P00210000',
          strikePriceCents: 21000,
          spotPriceCents: 20000,
          contractsCount: 1,
          netPremiumReceivedCents: 35000,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.id).toBeDefined();
      expect(res.body.data.eventType).toBe('ASSIGNED_STOCK');
      expect(res.body.data.effectiveCostBasisPerShareCents).toBe(20650);

      // Consultar listado de eventos
      const listRes = await request(app)
        .get('/api/v2/lifecycle/events?orderIntentId=int-test-12345');
      expect(listRes.status).toBe(200);
      expect(listRes.body.data).toHaveLength(1);
      expect(listRes.body.data[0].occSymbol).toBe('AAPL261120P00210000');
    });
  });
});
