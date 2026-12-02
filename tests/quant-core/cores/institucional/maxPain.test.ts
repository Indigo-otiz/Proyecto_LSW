import { describe, expect, it } from 'vitest';
import { cashLossAt, computeMaxPain } from '../../../../projects/packages/quant-core/src/cores/institucional/maxPain.js';
import { SYMMETRIC_CHAIN } from './fixtures.js';

const lossOf = (result: ReturnType<typeof computeMaxPain>, strike: number) =>
  result.losses.find(item => item.strike === strike)?.cashLoss;

describe('C05 Max Pain (INS-03)', () => {
  it('INS-03-A unique minimum: manual oracle 3000 / 2000 / 3000 gives 100', () => {
    // Loss(90)=100*(100-90)+100*(110-90)=3000; Loss(100)=100*(100-90)+100*(110-100)=2000; Loss(110)=100*(110-90)+100*(110-100)=3000.
    const result = computeMaxPain(SYMMETRIC_CHAIN, 100);
    expect(result.maxPainStrike).toBe(100);
    expect(lossOf(result, 90)).toBe(3000);
    expect(lossOf(result, 100)).toBe(2000);
    expect(lossOf(result, 110)).toBe(3000);
    expect(result.cashLoss).toBe(2000);
    expect(result.tiedStrikes).toEqual([100]);
  });

  it('cashLossAt weights calls below and puts above the settlement by Open Interest', () => {
    expect(cashLossAt(SYMMETRIC_CHAIN, 100)).toBe(2000);
    expect(cashLossAt(SYMMETRIC_CHAIN, 95)).toBe(100 * 5 + 100 * 5 + 100 * 15); // calls@90 x5, puts@100 x5, puts@110 x15
  });

  // Strikes 95, 110, 130 with calls 100/100/0 and puts 0/0/100:
  // Loss(95)=100*(130-95)=3500; Loss(110)=100*(110-95)+100*(130-110)=3500; Loss(130)=100*(130-95)+100*(130-110)=5500.
  const tiedChain = [
    { strike: 95, callOi: 100, putOi: 0 },
    { strike: 110, callOi: 100, putOi: 0 },
    { strike: 130, callOi: 0, putOi: 100 },
  ];

  it('INS-03-B equal minimum at 95 and 110 with spot 98 selects 95 (closest to spot)', () => {
    const result = computeMaxPain(tiedChain, 98);
    expect(lossOf(result, 95)).toBe(3500);
    expect(lossOf(result, 110)).toBe(3500);
    expect(lossOf(result, 130)).toBe(5500);
    expect(result.tiedStrikes).toEqual([95, 110]);
    expect(result.maxPainStrike).toBe(95);
    expect(computeMaxPain(tiedChain, 108).maxPainStrike).toBe(110);
  });

  // Strikes 90, 110, 130: Loss(90)=100*(110-90)... computed as puts@110 x20 + puts@130 x40 weights below.
  const symmetricTie = [
    { strike: 90, callOi: 100, putOi: 0 },
    { strike: 110, callOi: 100, putOi: 0 },
    { strike: 130, callOi: 0, putOi: 100 },
  ];

  it('INS-03-C equal minimum at 90 and 110 with spot 100 (equidistant) selects the lower strike 90', () => {
    // Loss(90)=100*(130-90)=4000; Loss(110)=100*(110-90)+100*(130-110)=4000; Loss(130)=100*40+100*20=6000.
    const result = computeMaxPain(symmetricTie, 100);
    expect(lossOf(result, 90)).toBe(4000);
    expect(lossOf(result, 110)).toBe(4000);
    expect(lossOf(result, 130)).toBe(6000);
    expect(result.maxPainStrike).toBe(90);
  });

  it('is deterministic and independent of the input order', () => {
    const reversed = [...symmetricTie].reverse();
    expect(computeMaxPain(reversed, 100)).toEqual(computeMaxPain(symmetricTie, 100));
  });

  it('treats float-rounding differences between decimal strikes as exact ties', () => {
    const chain = [
      { strike: 97.1, callOi: 100, putOi: 0 },
      { strike: 97.3, callOi: 100, putOi: 0 },
      { strike: 97.5, callOi: 0, putOi: 100 },
    ];
    // Loss(97.1)=100*(97.5-97.1)=40 and Loss(97.3)=100*(97.3-97.1)+100*(97.5-97.3)=40 in exact arithmetic.
    expect(computeMaxPain(chain, 97.2).maxPainStrike).toBe(97.1);
  });

  it('rejects an empty chain instead of fabricating a strike', () => {
    expect(() => computeMaxPain([], 100)).toThrow(RangeError);
  });
});
