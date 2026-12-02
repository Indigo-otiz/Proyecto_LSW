import { expect, it } from 'vitest';
import { available } from '@sixseven/contracts/common';
import { request, collar, results, value, optionReferences } from './fixtures.js';

it.each(optionReferences)('EPS-06/07: %s S_T=%s literal component reference', (kind, price, intrinsic, terminal, flow, cost, gross) => {
  const component = results(request(kind, [price]))[0]!.components[0]!;
  expect(component.kind).toBe('OPTION');
  if (component.kind !== 'OPTION') throw Error('fixture');
  expect(value(component.intrinsicUnit)).toBe(intrinsic);
  expect(value(component.terminalValue)).toBe(terminal);
  expect(value(component.entryCashFlow)).toBe(flow);
  expect(value(component.signedEntryCost)).toBe(cost);
  expect(value(component.grossPnl)).toBe(gross);
  expect(component.pnlBasis).toBe('BEFORE_COMPOSITION_FEES');
});
it.each(['LONG_PUT', 'SHORT_PUT'] as const)('EPS-05/07: %s explicit multiplier 7', kind => {
  const c = results(request(kind, [80], 2, 7, 3))[0]!.components[0]!;
  expect(value(c.grossPnl)).toBe(kind === 'LONG_PUT' ? 238 : -238);
  expect(Math.abs(value(c.entryCashFlow))).toBe(42);
});
it.each(['LONG_CALL','SHORT_CALL','LONG_PUT','SHORT_PUT'] as const)('EPS-07: %s zero premium and equilibrium', kind => {
  const input = request(kind, [100], 3, 7, 0);
  const c = results(input)[0]!.components[0]!;
  for (const metric of [c.terminalValue, c.entryCashFlow, c.signedEntryCost, c.grossPnl]) {
    expect(value(metric)).toBe(0); expect(Object.is(value(metric), -0)).toBe(false);
  }
});
it('EPS-06: large strike and S_T=0 retain unit payoff', () => {
  const input = request('LONG_PUT', [0], 1, 1, 0); input.composition.legs[0]!.contract.strike = 1e300;
  expect(value(results(input)[0]!.netPnl)).toBe(1e300);
});
it('EPS-08: fractional underlying units and cost basis', () => {
  const input = collar([120]);
  if (input.composition.underlyingPosition.availability !== 'AVAILABLE') throw Error('fixture');
  input.composition.underlyingPosition.value.quantity = .5;
  const c = results(input)[0]!.components.at(-1)!;
  expect(c.kind).toBe('UNDERLYING'); expect(c).not.toHaveProperty('multiplier');
  expect(value(c.terminalValue)).toBe(60); expect(value(c.entryCashFlow)).toBe(-50);
  expect(value(c.signedEntryCost)).toBe(50); expect(value(c.grossPnl)).toBe(10);
});
it('EPS-08: zero underlying cost and terminal price', () => {
  const input = collar([0]);
  if (input.composition.underlyingPosition.availability !== 'AVAILABLE') throw Error('fixture');
  input.composition.underlyingPosition.value.costBasisPerUnit = available(0);
  const c = results(input)[0]!.components.at(-1)!;
  for (const metric of [c.terminalValue,c.entryCashFlow,c.signedEntryCost,c.grossPnl]) expect(value(metric)).toBe(0);
});
