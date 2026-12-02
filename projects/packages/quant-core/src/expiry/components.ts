import { unavailable } from '@sixseven/contracts/common';
import type { OptionLeg, ExpiryPayoffRequest } from '@sixseven/contracts/strategies';
import type { ExpiryComponent } from '@sixseven/contracts/quant';
import { finiteAmount, mapAmount, scaleAmount } from './numericPolicy.js';

export function optionComponent(leg: OptionLeg, terminalPrice: number): ExpiryComponent {
  const direction = leg.side === 'LONG' ? 1 : -1;
  if (leg.entryPremiumPerUnit.availability !== 'AVAILABLE') throw new Error('Validated entry premium required');
  const premium = leg.entryPremiumPerUnit.value;
  const quantity = leg.contractQuantity, multiplier = leg.contract.multiplier;
  const entryCashFlow = mapAmount(scaleAmount(premium, quantity, multiplier), value => -direction * value);
  const signedEntryCost = mapAmount(entryCashFlow, value => -value);
  const supported = leg.contract.exerciseStyle === 'EUROPEAN';
  const intrinsicUnit = supported ? finiteAmount(leg.contract.optionType === 'CALL'
    ? Math.max(terminalPrice - leg.contract.strike, 0) : Math.max(leg.contract.strike - terminalPrice, 0))
    : unavailable('UNSUPPORTED_MODEL');
  const terminalValue = intrinsicUnit.availability === 'AVAILABLE'
    ? mapAmount(scaleAmount(intrinsicUnit.value, quantity, multiplier), value => direction * value)
    : intrinsicUnit;
  const grossPnl = intrinsicUnit.availability === 'AVAILABLE'
    ? mapAmount(scaleAmount(intrinsicUnit.value - premium, quantity, multiplier), value => direction * value)
    : intrinsicUnit;
  return { kind: 'OPTION', legId: leg.legId, contractId: leg.contract.contractId, side: leg.side,
    quantity, multiplier, intrinsicUnit, terminalValue, entryCashFlow, signedEntryCost, grossPnl,
    pnlBasis: 'BEFORE_COMPOSITION_FEES' };
}

type Underlying = Extract<ExpiryPayoffRequest['composition']['underlyingPosition'], { availability: 'AVAILABLE' }>['value'];
export function underlyingComponent(position: Underlying, terminalPrice: number): ExpiryComponent {
  if (position.costBasisPerUnit.availability !== 'AVAILABLE') throw new Error('Validated cost basis required');
  const direction = position.side === 'LONG' ? 1 : -1;
  const cost = position.costBasisPerUnit.value;
  const entryCashFlow = mapAmount(scaleAmount(cost, position.quantity), value => -direction * value);
  return { kind: 'UNDERLYING', underlyingSymbol: position.underlyingSymbol, side: position.side,
    quantity: position.quantity, terminalUnitValue: finiteAmount(terminalPrice),
    terminalValue: mapAmount(scaleAmount(terminalPrice, position.quantity), value => direction * value),
    entryCashFlow, signedEntryCost: mapAmount(entryCashFlow, value => -value),
    grossPnl: mapAmount(scaleAmount(terminalPrice - cost, position.quantity), value => direction * value),
    pnlBasis: 'BEFORE_COMPOSITION_FEES' };
}
