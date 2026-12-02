import { describe, expect, it } from 'vitest';
import { checkUnderlyingCoverage, isMonthlyExpiration } from '../../projects/packages/quant-core/src/backtesting/coverage.js';
import { simulateHistoricalPosition } from '../../projects/packages/quant-core/src/backtesting/position.js';
import { runAutomaticBacktest } from '../../projects/packages/quant-core/src/backtesting/automatic.js';
import { makeDataset, weekdays } from './fixtures.js';

const bars = (from: string, to: string, skip: string[] = []) => makeDataset({ from, to, skip }).underlying;

describe('checkUnderlyingCoverage e isMonthlyExpiration (S-D)', () => {
  it('detecta inicio sin velas, calentamiento insuficiente, final no alcanzado y huecos', () => {
    const underlying = bars('2026-01-02', '2026-06-30');
    expect(checkUnderlyingCoverage({ underlying, start: '2026-07-06', warmupSessions: 5, end: '2026-07-10', strictEnd: true })).toMatchObject({ reasonCode: 'DATA_INCOMPLETE' });
    expect(checkUnderlyingCoverage({ underlying, start: '2026-01-05', warmupSessions: 21, end: '2026-03-02', strictEnd: true })).toMatchObject({ details: { required: 21 } });
    expect(checkUnderlyingCoverage({ underlying, start: '2026-03-02', warmupSessions: 21, end: '2026-07-02', strictEnd: true })).toMatchObject({ details: { lastSession: '2026-06-30', end: '2026-07-02' } });
    expect(checkUnderlyingCoverage({ underlying, start: '2026-03-02', warmupSessions: 21, end: '2026-06-30', strictEnd: true })).toBeNull();
    const gapped = bars('2026-01-02', '2026-06-30', weekdays('2026-04-06', '2026-04-14'));
    expect(checkUnderlyingCoverage({ underlying: gapped, start: '2026-03-02', warmupSessions: 21, end: '2026-06-30', strictEnd: true })).toMatchObject({ details: { after: '2026-04-03', before: '2026-04-15' } });
  });

  it('llegada estricta con tolerancia de festivo y laxa de 5 días', () => {
    const toThursday = bars('2024-11-01', '2025-04-17');
    // Viernes Santo 2025-04-18: velas hasta el jueves anterior.
    expect(checkUnderlyingCoverage({ underlying: toThursday, start: '2025-03-10', warmupSessions: 21, end: '2025-04-18', strictEnd: true })).toBeNull();
    expect(checkUnderlyingCoverage({ underlying: bars('2024-11-01', '2025-04-16'), start: '2025-03-10', warmupSessions: 21, end: '2025-04-18', strictEnd: true })).not.toBeNull();
    expect(checkUnderlyingCoverage({ underlying: bars('2024-11-01', '2025-04-16'), start: '2025-03-10', warmupSessions: 21, end: '2025-04-20', strictEnd: false })).toBeNull();
  });

  it('el modo automático exige llegar al último vencimiento mensual de la ventana', () => {
    const underlying = bars('2024-11-01', '2025-07-16');
    expect(checkUnderlyingCoverage({ underlying, start: '2025-03-03', warmupSessions: 21, end: '2025-07-20', strictEnd: false })).toBeNull();
    expect(checkUnderlyingCoverage({ underlying, start: '2025-03-03', warmupSessions: 21, end: '2025-07-20', strictEnd: false, reachLastMonthlyExpiration: true }))
      .toMatchObject({ details: { lastMonthlyExpiration: '2025-07-18' } });
  });

  it('gapEnd limita la búsqueda de huecos a la salida real (S-B)', () => {
    const underlying = bars('2025-11-03', '2026-05-29', weekdays('2026-04-21', '2026-04-30'));
    expect(checkUnderlyingCoverage({ underlying, start: '2026-03-02', warmupSessions: 21, end: '2026-05-15', strictEnd: true })).not.toBeNull();
    expect(checkUnderlyingCoverage({ underlying, start: '2026-03-02', warmupSessions: 21, end: '2026-05-15', strictEnd: true, gapEnd: '2026-04-01' })).toBeNull();
  });

  it('isMonthlyExpiration reconoce el tercer viernes y el jueves previo a un viernes festivo', () => {
    expect(isMonthlyExpiration('2026-08-21')).toBe(true);
    expect(isMonthlyExpiration('2025-04-17')).toBe(true);
    expect(isMonthlyExpiration('2026-08-28')).toBe(false);
    expect(isMonthlyExpiration('2026-08-20')).toBe(true); // jueves anterior al tercer viernes 2026-08-21
    expect(isMonthlyExpiration('2026-08-14')).toBe(false);
  });
});

describe('Regresiones S-A y S-B en el motor', () => {
  it('S-A posición única con vencimiento festivo y velas hasta el día anterior se liquida (D8)', () => {
    const dataset = makeDataset({ from: '2024-11-01', to: '2025-04-17' });
    const result = simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: '2025-03-10', expiration: '2025-04-18', strike: 205, premiumPolicy: 'ESTIMATED_ONLY' }, dataset);
    expect(result).toMatchObject({ status: 'OK', summary: { exitSession: '2025-04-17' } });
    if (result.status === 'OK') expect(result.limitations.some((l) => l.includes('festivo'))).toBe(true);
  });

  it('S-A automático con fin en Viernes Santo y velas hasta el jueves responde OK', async () => {
    const result = await runAutomaticBacktest({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-01-02', end: '2025-04-18', premiumPolicy: 'ESTIMATED_ONLY', confluence: { enabled: false, cores: ['TECNICO'], weights: {}, thresholdPct: 60 } }, makeDataset({ from: '2024-01-01', to: '2025-04-17' }));
    expect(result.status).toBe('OK');
  });

  it('S-B un hueco posterior al cierre anticipado no bloquea la simulación', () => {
    const dataset = makeDataset({ from: '2025-11-03', to: '2026-06-30', skip: weekdays('2026-04-21', '2026-04-30') });
    const result = simulateHistoricalPosition({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: '2026-03-02', expiration: '2026-05-15', strike: 205, exitDate: '2026-04-01', premiumPolicy: 'ESTIMATED_ONLY' }, dataset);
    expect(result).toMatchObject({ status: 'OK', summary: { exitReason: 'EXIT_DATE', exitSession: '2026-04-01' } });
  });
});
