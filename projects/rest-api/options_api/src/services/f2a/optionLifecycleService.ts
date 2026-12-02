import crypto from 'node:crypto';
import {
  calculateCspAssignmentResult,
  calculateCoveredCallAssignmentResult,
} from '@sixseven/quant-core/f2a';
import type {
  F2ALifecycleRepositoryPort,
  LifecycleEventRecord,
} from '../../repositories/f2a/ports.js';

export interface ExpirationEvaluationResult {
  strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  occSymbol: string;
  strikePriceCents: number;
  spotPriceCents: number;
  isAssigned: boolean;
  eventType: 'EXPIRED_WORTHLESS' | 'ASSIGNED_STOCK';
  sharesTransferred: number;
  totalCashExchangedCents: number;
  effectiveCostBasisPerShareCents: number;
  realizedPnlCents: number;
  summaryExplanation: string;
}

export class OptionLifecycleService {
  constructor(private readonly lifecycleRepository: F2ALifecycleRepositoryPort) {}

  evaluateExpiration(params: {
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
    occSymbol: string;
    strikePriceCents: number;
    spotPriceCents: number;
    contractsCount: number;
    netPremiumReceivedCents: number;
    stockInitialCostBasisCents?: number | undefined;
  }): ExpirationEvaluationResult {
    const {
      strategyType,
      occSymbol,
      strikePriceCents,
      spotPriceCents,
      contractsCount,
      netPremiumReceivedCents,
      stockInitialCostBasisCents = strikePriceCents,
    } = params;

    const sharesPerContract = 100;
    const totalShares = contractsCount * sharesPerContract;

    if (strategyType === 'CASH_SECURED_PUT') {
      // Put is ITM (assigned) if Spot < Strike
      const isAssigned = spotPriceCents < strikePriceCents;

      if (isAssigned) {
        const assignment = calculateCspAssignmentResult(
          strikePriceCents,
          contractsCount,
          netPremiumReceivedCents,
          sharesPerContract
        );

        return {
          strategyType,
          occSymbol,
          strikePriceCents,
          spotPriceCents,
          isAssigned: true,
          eventType: 'ASSIGNED_STOCK',
          sharesTransferred: assignment.sharesAcquired,
          totalCashExchangedCents: assignment.totalCashDisbursedCents,
          effectiveCostBasisPerShareCents: assignment.effectiveCostBasisPerShareCents,
          realizedPnlCents: 0, // unrealized until stock is sold later
          summaryExplanation: `Spot ($${(spotPriceCents / 100).toFixed(2)}) < Strike ($${(strikePriceCents / 100).toFixed(2)}). Asignación obligatoria: se adquieren ${assignment.sharesAcquired} acciones amortizadas con prima. Costo base neto: $${(assignment.effectiveCostBasisPerShareCents / 100).toFixed(2)}/acción.`,
        };
      } else {
        // Expired worthless OTM
        return {
          strategyType,
          occSymbol,
          strikePriceCents,
          spotPriceCents,
          isAssigned: false,
          eventType: 'EXPIRED_WORTHLESS',
          sharesTransferred: 0,
          totalCashExchangedCents: 0,
          effectiveCostBasisPerShareCents: 0,
          realizedPnlCents: netPremiumReceivedCents,
          summaryExplanation: `Spot ($${(spotPriceCents / 100).toFixed(2)}) >= Strike ($${(strikePriceCents / 100).toFixed(2)}). El Put expira sin valor: el operador retiene el 100% de la prima recibida ($${(netPremiumReceivedCents / 100).toFixed(2)}) y libera el colateral.`,
        };
      }
    } else {
      // Covered Call is ITM (assigned) if Spot > Strike
      const isAssigned = spotPriceCents > strikePriceCents;

      if (isAssigned) {
        const assignment = calculateCoveredCallAssignmentResult(
          strikePriceCents,
          contractsCount,
          stockInitialCostBasisCents,
          netPremiumReceivedCents,
          sharesPerContract
        );

        return {
          strategyType,
          occSymbol,
          strikePriceCents,
          spotPriceCents,
          isAssigned: true,
          eventType: 'ASSIGNED_STOCK',
          sharesTransferred: assignment.sharesSold,
          totalCashExchangedCents: assignment.totalCashReceivedCents,
          effectiveCostBasisPerShareCents: strikePriceCents,
          realizedPnlCents: assignment.realizedPnlCents,
          summaryExplanation: `Spot ($${(spotPriceCents / 100).toFixed(2)}) > Strike ($${(strikePriceCents / 100).toFixed(2)}). Asignación de Call: se entregan ${assignment.sharesSold} acciones a precio Strike, capturando ganancia de capital más prima. P&L realizado: $${(assignment.realizedPnlCents / 100).toFixed(2)}.`,
        };
      } else {
        // Expired worthless OTM
        return {
          strategyType,
          occSymbol,
          strikePriceCents,
          spotPriceCents,
          isAssigned: false,
          eventType: 'EXPIRED_WORTHLESS',
          sharesTransferred: 0,
          totalCashExchangedCents: 0,
          effectiveCostBasisPerShareCents: stockInitialCostBasisCents,
          realizedPnlCents: netPremiumReceivedCents,
          summaryExplanation: `Spot ($${(spotPriceCents / 100).toFixed(2)}) <= Strike ($${(strikePriceCents / 100).toFixed(2)}). El Call expira sin valor: el operador retiene el 100% de las acciones y la prima completa ($${(netPremiumReceivedCents / 100).toFixed(2)}).`,
        };
      }
    }
  }

  async processAssignment(params: {
    orderIntentId?: string | undefined;
    occSymbol: string;
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL';
    strikePriceCents: number;
    spotPriceCents: number;
    contractsCount: number;
    netPremiumReceivedCents: number;
    stockInitialCostBasisCents?: number | undefined;
  }): Promise<LifecycleEventRecord> {
    const evaluation = this.evaluateExpiration(params);

    const record: LifecycleEventRecord = {
      id: crypto.randomUUID(),
      orderIntentId: params.orderIntentId,
      occSymbol: params.occSymbol,
      strategyType: params.strategyType,
      eventType: evaluation.eventType,
      strikePriceCents: params.strikePriceCents,
      spotPriceCents: params.spotPriceCents,
      sharesTransferred: evaluation.sharesTransferred,
      totalCashExchangedCents: evaluation.totalCashExchangedCents,
      effectiveCostBasisPerShareCents: evaluation.effectiveCostBasisPerShareCents,
      realizedPnlCents: evaluation.realizedPnlCents,
      createdAt: new Date().toISOString(),
    };

    return this.lifecycleRepository.recordEvent(record);
  }

  async listEvents(orderIntentId?: string): Promise<LifecycleEventRecord[]> {
    return this.lifecycleRepository.listEvents(orderIntentId);
  }
}
