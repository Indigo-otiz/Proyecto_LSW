import { available, unavailable, type DomainFailure } from '@sixseven/contracts/common';
import type { SingleLegRequest, StrategyMetrics } from '@sixseven/contracts/strategies';

function finiteBound(value: number): StrategyMetrics['maxProfit'] {
  if (value < 0) {
    return { availability: 'UNAVAILABLE', value: null, reason: {
      code: 'INVALID_DATA', message: 'El límite analítico negativo no es representable como magnitud no negativa.',
    } };
  }
  return available({ kind: 'FINITE', value: value === 0 ? 0 : value });
}

export function calculateSingleLegMetrics(request: SingleLegRequest): StrategyMetrics | DomainFailure {
  const leg = request.composition.legs[0];
  if (!leg) return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT' };
  if (leg.contract.exerciseStyle !== 'EUROPEAN') {
    return {
      maxProfit: unavailable('UNSUPPORTED_MODEL'), maxLoss: unavailable('UNSUPPORTED_MODEL'),
      breakevens: unavailable('UNSUPPORTED_MODEL'), netEntryPremiumCashFlow: unavailable('UNSUPPORTED_MODEL'),
      exposures: unavailable('NOT_APPLICABLE'),
    };
  }
  if (leg.entryPremiumPerUnit.availability !== 'AVAILABLE')
    return { category: 'VALIDATION', reasonCode: 'INVALID_INPUT' };

  const isLong = leg.side === 'LONG';
  const isCall = leg.contract.optionType === 'CALL';
  const units = leg.contractQuantity * leg.contract.multiplier;
  // Preserve the left-to-right scaling used by the terminal engine.
  const premium = leg.entryPremiumPerUnit.value * leg.contractQuantity * leg.contract.multiplier;
  const debit = premium + request.fees.amount;
  const credit = premium - request.fees.amount;
  const effectivePremium = (isLong ? debit : credit) / units;
  const breakeven = leg.contract.strike + (isCall ? effectivePremium : -effectivePremium);
  const putBound = isCall ? 0 : isLong
    ? leg.contract.strike * leg.contractQuantity * leg.contract.multiplier - premium - request.fees.amount
    : leg.contract.strike * leg.contractQuantity * leg.contract.multiplier - premium + request.fees.amount;
  if (![units, premium, isLong ? debit : credit, effectivePremium, breakeven, putBound].every(Number.isFinite))
    return { category: 'INTERNAL', reasonCode: 'NUMERIC_RANGE' };

  const noBreakeven = breakeven < 0 || (!isLong && credit < 0);
  return {
    maxProfit: isCall && isLong ? available({ kind: 'UNBOUNDED' }) : finiteBound(isLong ? putBound : credit),
    maxLoss: isCall && !isLong ? available({ kind: 'UNBOUNDED' }) : finiteBound(isLong ? debit : putBound),
    breakevens: noBreakeven ? { availability: 'UNAVAILABLE', value: null, reason: {
      code: 'NO_SOLUTION', message: 'La raíz algebraica no produce un equilibrio en el dominio del payoff.',
    } } : available([breakeven === 0 ? 0 : breakeven]),
    netEntryPremiumCashFlow: available(isLong ? (debit === 0 ? 0 : -debit) : (credit === 0 ? 0 : credit)),
    exposures: unavailable('NOT_APPLICABLE'),
  };
}
