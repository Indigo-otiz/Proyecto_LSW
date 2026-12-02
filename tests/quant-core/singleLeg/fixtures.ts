import { available, unavailable } from '@sixseven/contracts/common';
import { SingleLegRequestSchema, type SingleLegRequest } from '@sixseven/contracts/strategies';
import { id } from '../../fixtures.js';

export const expirationAt = '2027-01-01T00:00:00.000Z';
export const valuationAt = '2026-01-01T00:00:00.000Z';
export const SECONDS_PER_ACT365_YEAR = 31536000;

export type SingleLegKind = 'LONG_CALL' | 'SHORT_CALL' | 'LONG_PUT' | 'SHORT_PUT';

export function makeSingleLegRequest(
  kind: SingleLegKind = 'LONG_CALL',
  options: {
    strike?: number;
    premium?: number;
    quantity?: number;
    multiplier?: number;
    fees?: number;
    exerciseStyle?: 'EUROPEAN' | 'AMERICAN';
    scenarios?: SingleLegRequest['scenarios'];
    fundingContext?: SingleLegRequest['fundingContext'];
  } = {}
): SingleLegRequest {
  const {
    strike = 100,
    premium = 5,
    quantity = 1,
    multiplier = 100,
    fees = 10,
    exerciseStyle = 'EUROPEAN',
    fundingContext,
  } = options;

  const [side, type] = kind.split('_') as ['LONG' | 'SHORT', 'CALL' | 'PUT'];

  const defaultScenarios = options.scenarios ?? [
    {
      scenarioId: id(40),
      scenarioAt: expirationAt,
      expirationAt,
      underlyingPrice: 90,
      valuationMode: 'EXPIRY_PAYOFF' as const,
      assumptions: unavailable('NOT_APPLICABLE'),
    },
    {
      scenarioId: id(41),
      scenarioAt: expirationAt,
      expirationAt,
      underlyingPrice: 100,
      valuationMode: 'EXPIRY_PAYOFF' as const,
      assumptions: unavailable('NOT_APPLICABLE'),
    },
    {
      scenarioId: id(42),
      scenarioAt: expirationAt,
      expirationAt,
      underlyingPrice: 110,
      valuationMode: 'EXPIRY_PAYOFF' as const,
      assumptions: unavailable('NOT_APPLICABLE'),
    },
  ];

  return SingleLegRequestSchema.parse({
    inputId: id(1),
    contractVersion: '1.0.0',
    valuationAt,
    fees: { amount: fees, currency: 'USD' },
    composition: {
      compositionId: id(2),
      kind,
      definitionVersion: '1.0.0',
      underlyingSymbol: 'SPY',
      currency: 'USD',
      legs: [
        {
          legId: id(10),
          contract: {
            contractId: id(20),
            underlyingSymbol: 'SPY',
            optionType: type,
            exerciseStyle,
            strike,
            expirationAt,
            multiplier,
            currency: 'USD',
          },
          side,
          contractQuantity: quantity,
          entryPremiumPerUnit: available(premium),
          openedAt: unavailable('NOT_PROVIDED'),
        },
      ],
      underlyingPosition: unavailable('NOT_APPLICABLE'),
    },
    scenarios: defaultScenarios,
    fundingContext,
  });
}

/** Pre-computed analytical expectations calculated by hand (Design D3) */
export const canonicalExpectations = {
  LONG_CALL: {
    // Strike 100, Premium 5, Qty 1, Mult 100, Fees 10
    netCashFlow: -510,
    maxProfitKind: 'UNBOUNDED' as const,
    maxProfitValue: null,
    maxLossKind: 'FINITE' as const,
    maxLossValue: 510,
    breakeven: 105.1,
    pnlAt90: -510,
    pnlAt100: -510,
    pnlAt110: 490,
  },
  SHORT_CALL: {
    // Strike 100, Premium 5, Qty 1, Mult 100, Fees 10
    netCashFlow: 490,
    maxProfitKind: 'FINITE' as const,
    maxProfitValue: 490,
    maxLossKind: 'UNBOUNDED' as const,
    maxLossValue: null,
    breakeven: 104.9,
    pnlAt90: 490,
    pnlAt100: 490,
    pnlAt110: -510,
  },
  LONG_PUT: {
    // Strike 100, Premium 4, Qty 1, Mult 100, Fees 10 -> totalCost = 410
    netCashFlow: -410,
    maxProfitKind: 'FINITE' as const,
    maxProfitValue: 9590, // (100 * 100) - 410
    maxLossKind: 'FINITE' as const,
    maxLossValue: 410,
    breakeven: 95.9, // 100 - 410/100
    pnlAt90: 590, // (100 - 90)*100 - 410
    pnlAt100: -410,
    pnlAt110: -410,
  },
  SHORT_PUT: {
    // Strike 100, Premium 4, Qty 1, Mult 100, Fees 10 -> netCredit = 390
    netCashFlow: 390,
    maxProfitKind: 'FINITE' as const,
    maxProfitValue: 390,
    maxLossKind: 'FINITE' as const,
    maxLossValue: 9610, // (100 * 100) - 390
    breakeven: 96.1, // 100 - 390/100
    pnlAt90: -610, // (90 - 100)*100 + 390
    pnlAt100: 390,
    pnlAt110: 390,
  },
} as const;

export function makeMixedScenariosRequest(): SingleLegRequest {
  const scenarioAt = '2026-06-01T00:00:00.000Z';
  const timeToExpiryYears = (Date.parse(expirationAt) - Date.parse(scenarioAt)) / 1000 / SECONDS_PER_ACT365_YEAR;

  return makeSingleLegRequest('LONG_CALL', {
    scenarios: [
      {
        scenarioId: id(50),
        scenarioAt: expirationAt,
        expirationAt,
        underlyingPrice: 120,
        valuationMode: 'EXPIRY_PAYOFF',
        assumptions: unavailable('NOT_APPLICABLE'),
      },
      {
        scenarioId: id(51),
        scenarioAt,
        expirationAt,
        underlyingPrice: 105,
        valuationMode: 'MARK_TO_MARKET',
        assumptions: available({
          volatilityAnnual: 0.2,
          riskFreeRateAnnual: 0.05,
          dividendYieldAnnual: 0.0,
          timeToExpiryYears,
        }),
      },
    ],
  });
}

export function makeAmericanOptionRequest(): SingleLegRequest {
  return makeSingleLegRequest('LONG_CALL', {
    exerciseStyle: 'AMERICAN',
  });
}

export function makeExcessiveFeesPutRequest(): SingleLegRequest {
  // Strike 10, Premium 2, Quantity 1, Multiplier 100, Fees 1200
  // Effective cost = 200 + 1200 = 1400. Per unit cost = 14.
  // Strike - 14 = -4 < 0 (unrepresentable breakeven)
  return makeSingleLegRequest('LONG_PUT', {
    strike: 10,
    premium: 2,
    quantity: 1,
    multiplier: 100,
    fees: 1200,
  });
}

export function makeFundingContextRequest(): SingleLegRequest {
  return makeSingleLegRequest('LONG_CALL', {
    fundingContext: {
      reservedCash: available({ amount: 5000, currency: 'USD' }),
      eligibility: 'NOT_ASSESSED',
    },
  });
}
