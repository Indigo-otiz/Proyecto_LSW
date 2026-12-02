import { randomUUID } from 'node:crypto';
import type {
  BrokerOrderIntent,
  BrokerCredentials,
  BrokerPreflightResult,
  BrokerOrderSubmissionResult,
  BrokerAdapterPort,
} from '@sixseven/contracts';
import { formatOccSymbol } from '@sixseven/contracts';
import { AlpacaPaperBrokerAdapter } from '../../adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { WebullPaperBrokerAdapter } from '../../adapters/brokers/webull/webullPaperAdapter.js';
import { IbkrUnifiedBrokerAdapter } from '../../adapters/brokers/ibkr/ibkrUnifiedBrokerAdapter.js';

export interface ExecuteStrategyOrderParams {
  userId?: string;
  accountId: string;
  broker: 'ALPACA' | 'WEBULL' | 'IBKR';
  strategyType: 'COVERED_CALL' | 'CASH_SECURED_PUT';
  underlyingSymbol: string;
  strikePrice: number;
  expirationDate: string; // 'YYYY-MM-DD'
  optionType: 'CALL' | 'PUT';
  orderAction?: 'SELL_TO_OPEN' | 'BUY_TO_CLOSE';
  contractsCount: number;
  limitPrice?: number;
  credentials: BrokerCredentials;
  availableCashCents?: number;
  ownedSharesCount?: number;
}

export interface MultibrokerServiceOptions {
  alpacaAdapter?: AlpacaPaperBrokerAdapter;
  webullAdapter?: WebullPaperBrokerAdapter;
  ibkrAdapter?: BrokerAdapterPort;
  persistenceSaver?: ((intent: BrokerOrderIntent) => Promise<void>) | undefined;
}

export class MultibrokerExecutionService {
  private readonly alpacaAdapter: AlpacaPaperBrokerAdapter;
  private readonly webullAdapter: WebullPaperBrokerAdapter;
  private readonly ibkrAdapter: BrokerAdapterPort;
  private readonly persistenceSaver?: ((intent: BrokerOrderIntent) => Promise<void>) | undefined;
  private readonly inMemoryIntents = new Map<string, BrokerOrderIntent>();

  constructor(options: MultibrokerServiceOptions = {}) {
    this.alpacaAdapter = options.alpacaAdapter || new AlpacaPaperBrokerAdapter();
    this.webullAdapter = options.webullAdapter || new WebullPaperBrokerAdapter();
    this.ibkrAdapter = options.ibkrAdapter || new IbkrUnifiedBrokerAdapter();
    this.persistenceSaver = options.persistenceSaver;
  }

  public validatePreflight(params: ExecuteStrategyOrderParams): BrokerPreflightResult {
    const contracts = params.contractsCount;
    if (contracts <= 0) {
      return {
        passed: false,
        reasonCode: 'INVALID_CONTRACTS_COUNT',
        details: 'El número de contratos debe ser mayor a cero',
      };
    }

    if (params.strategyType === 'CASH_SECURED_PUT') {
      const strikeCents = Math.round(params.strikePrice * 100);
      const requiredCashCents = strikeCents * 100 * contracts;

      // Sin dato de saldo no se aprueba (H-12): la ausencia no equivale a fondos suficientes.
      if (params.availableCashCents === undefined) {
        return {
          passed: false,
          reasonCode: 'CASH_DATA_REQUIRED',
          details: 'Se requiere el efectivo disponible (de procedencia verificada) para validar el colateral del CSP',
        };
      }
      if (params.availableCashCents < requiredCashCents) {
        return {
          passed: false,
          reasonCode: 'INSUFFICIENT_FUNDS',
          details: `Efectivo insuficiente ($${(params.availableCashCents / 100).toFixed(2)}) para cubrir el colateral requerido ($${(requiredCashCents / 100).toFixed(2)})`,
        };
      }
    } else if (params.strategyType === 'COVERED_CALL') {
      const requiredShares = 100 * contracts;
      if (params.ownedSharesCount !== undefined && params.ownedSharesCount < requiredShares) {
        return {
          passed: false,
          reasonCode: 'INSUFFICIENT_SHARES_COVERAGE',
          details: `Acciones insuficientes en cartera (${params.ownedSharesCount} poseídas) para cubrir ${requiredShares} acciones requeridas para Covered Call`,
        };
      }
    }

    return {
      passed: true,
    };
  }

  public async executeOrder(params: ExecuteStrategyOrderParams): Promise<{
    intent: BrokerOrderIntent;
    submission: BrokerOrderSubmissionResult;
  }> {
    const preflight = this.validatePreflight(params);
    if (!preflight.passed) {
      throw new Error(`Preflight check failed: ${preflight.reasonCode} - ${preflight.details}`);
    }

    const optionSymbol = formatOccSymbol({
      underlyingSymbol: params.underlyingSymbol,
      expirationDate: params.expirationDate,
      optionType: params.optionType,
      strikePrice: params.strikePrice,
    });

    const strikeCents = Math.round(params.strikePrice * 100);
    const requiredCollateralCents =
      params.strategyType === 'CASH_SECURED_PUT'
        ? strikeCents * 100 * params.contractsCount
        : 0;
    const requiredShares =
      params.strategyType === 'COVERED_CALL' ? 100 * params.contractsCount : 0;

    const id = randomUUID();
    const clientOrderId = `ORD-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    const intent: BrokerOrderIntent = {
      id,
      clientOrderId,
      accountId: params.accountId,
      ownerRef: params.userId || 'user-anonymous',
      broker: params.broker,
      strategyType: params.strategyType,
      symbol: params.underlyingSymbol.toUpperCase().trim(),
      optionSymbol,
      orderAction: params.orderAction || 'SELL_TO_OPEN',
      contractsCount: params.contractsCount,
      strikeCents,
      limitPriceCents: params.limitPrice ? Math.round(params.limitPrice * 100) : null,
      orderType: params.limitPrice ? 'LIMIT' : 'MARKET',
      requiredCollateralCents,
      requiredShares,
      status: 'CREATED',
      brokerOrderId: null,
      filledQuantity: 0,
      filledAvgPriceCents: null,
      lastErrorMessage: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    let submission: BrokerOrderSubmissionResult;
    try {
      switch (params.broker) {
        case 'ALPACA':
          submission = await this.alpacaAdapter.submitOrder(intent, params.credentials);
          break;
        case 'WEBULL':
          submission = await this.webullAdapter.submitOrder(intent, params.credentials);
          break;
        case 'IBKR':
          submission = await this.ibkrAdapter.submitOrder(intent, params.credentials);
          break;
        default:
          throw new Error(`Unsupported broker: ${params.broker}`);
      }

      if (submission.status === 'ACCEPTED') {
        intent.status = 'ACCEPTED';
        intent.brokerOrderId = submission.brokerOrderId || null;
      } else if (submission.status === 'REJECTED') {
        intent.status = 'REJECTED';
        intent.lastErrorMessage = submission.errorMessage || 'Rejected by broker';
      } else {
        // UNKNOWN jamás se reclasifica como REJECTED (D2): el resultado es incierto y no se reenvía.
        intent.status = 'UNKNOWN';
        intent.lastErrorMessage = submission.errorMessage || 'Resultado incierto de la transmisión';
      }
    } catch (err: any) {
      // Un adaptador que lanza tras iniciar la transmisión deja un resultado incierto (D2).
      intent.status = 'UNKNOWN';
      intent.lastErrorMessage = err?.message || 'Error transmitting order to broker';
      submission = {
        status: 'UNKNOWN',
        clientOrderId,
        brokerOrderId: null,
        errorMessage: err?.message || 'Broker communication error',
      };
    }

    intent.updatedAt = new Date().toISOString();
    this.inMemoryIntents.set(intent.id, intent);

    if (this.persistenceSaver) {
      await this.persistenceSaver(intent).catch(() => {});
    }

    return {
      intent,
      submission,
    };
  }

  public getIntent(id: string): BrokerOrderIntent | undefined {
    return this.inMemoryIntents.get(id);
  }
}
