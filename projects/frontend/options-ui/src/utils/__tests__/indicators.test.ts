import { describe, it, expect } from 'vitest';
import type { Candle } from '@sixseven/contracts';
import {
  calcEMA,
  calcBollingerBands,
  filterCandlesByDate,
  getStartDateForPreset,
} from '../indicators';

describe('utils/indicators', () => {
  it('calcula EMA correctamente alineada a las velas', () => {
    const items = [
      { time: '2026-01-01', close: 10 },
      { time: '2026-01-02', close: 20 },
      { time: '2026-01-03', close: 30 },
      { time: '2026-01-04', close: 40 },
      { time: '2026-01-05', close: 50 },
    ];
    const ema3 = calcEMA(items, 3);
    expect(ema3).toHaveLength(3); // items 3, 4, 5
    expect(ema3[0]?.time).toBe('2026-01-03');
    // First SMA seed = (10 + 20 + 30) / 3 = 20
    expect(ema3[0]?.value).toBeCloseTo(20);
    // Next EMA: alpha = 2 / (3 + 1) = 0.5; value = 40 * 0.5 + 20 * 0.5 = 30
    expect(ema3[1]?.value).toBeCloseTo(30);
  });

  it('calcula Bandas de Bollinger con ancho esperado', () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      time: `2026-01-${String(i + 1).padStart(2, '0')}`,
      close: 100 + (i % 2 === 0 ? 2 : -2),
    }));
    const bb = calcBollingerBands(items, 20, 2);
    expect(bb.middle.length).toBe(6);
    expect(bb.upper.length).toBe(6);
    expect(bb.lower.length).toBe(6);
    expect(bb.upper[0]!.value).toBeGreaterThan(bb.middle[0]!.value);
    expect(bb.middle[0]!.value).toBeGreaterThan(bb.lower[0]!.value);
  });

  it('filtra velas por rango de fechas', () => {
    const candles: Candle[] = [
      { timestamp: '2026-01-05T00:00:00Z', time: 1767571200, open: 10, high: 11, low: 9, close: 10, volume: 100 },
      { timestamp: '2026-02-10T00:00:00Z', time: 1770681600, open: 12, high: 13, low: 11, close: 12, volume: 100 },
      { timestamp: '2026-03-15T00:00:00Z', time: 1773532800, open: 14, high: 15, low: 13, close: 14, volume: 100 },
    ];

    const filtered = filterCandlesByDate(candles, '2026-02-01', '2026-02-28');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.timestamp).toBe('2026-02-10T00:00:00Z');
  });

  it('calcula fecha de inicio para presets correctamente', () => {
    const base = new Date('2026-11-20T12:00:00Z');
    expect(getStartDateForPreset('1M', base)).toBe('2026-10-20');
    expect(getStartDateForPreset('3M', base)).toBe('2026-08-20');
    expect(getStartDateForPreset('ALL', base)).toBeUndefined();
  });
});
