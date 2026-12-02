// v2-integridad-simulacion-historica · [BKT-32]…[BKT-36]. Datos SINTÉTICOS (fixtures): ninguna prima, vela ni
// ejecución real. Las fórmulas financieras no cambian; estas pruebas fijan supuestos, procedencia y declaraciones.
import { describe, expect, it } from 'vitest';
import { BacktestAutoResultSchema, BacktestResultSchema, type BacktestAutoRequestInput } from '@sixseven/contracts';
import { simulateHistoricalPosition, BASE_LIMITATIONS } from '../../projects/packages/quant-core/src/backtesting/position.js';
import { listEntryContracts } from '../../projects/packages/quant-core/src/backtesting/entryContracts.js';
import {
  AUTOMATIC_PARTIAL_POLICY_LIMITATION, AUTOMATIC_STRATEGY_RULES, runAutomaticBacktest,
} from '../../projects/packages/quant-core/src/backtesting/automatic.js';
import { contract, makeDataset } from './fixtures.js';

function ok<T extends { status: string }>(result: T): Extract<T, { status: 'OK' }> {
  if (result.status !== 'OK') throw new Error(`Se esperaba OK: ${JSON.stringify(result)}`);
  return result as Extract<T, { status: 'OK' }>;
}

const ENTRY = '2026-07-01';
const FROM = '2026-04-01';
const TO = '2026-09-30';
const EXISTENCE = BASE_LIMITATIONS[BASE_LIMITATIONS.length - 1]!;
// Vencimiento OTM (cierre 224.23 > strike 205): la put expira sin valor; prima observada 3.2 el día de entrada.
const expiredOtm = () => makeDataset({ from: FROM, to: TO, closes: { '2026-08-20': 224.23 },
  contracts: [contract('PUT', 205, '2026-08-20', { [ENTRY]: 3.2 })] });
// Vencimiento ITM (cierre 190 < strike 205): asignación.
const assigned = () => makeDataset({ from: FROM, to: TO, closes: { '2026-08-20': 190 },
  contracts: [contract('PUT', 205, '2026-08-20', { [ENTRY]: 3.2 })] });
const base = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY, expiration: '2026-08-20', strike: 205 } as const;

describe('C.5 · comisiones y deslizamiento (BKT-32, fórmulas sin cambios)', () => {
  it('1/3. comisión y deslizamiento 0 explícitos: se declaran aplicados y no se descuenta nada', () => {
    const result = ok(simulateHistoricalPosition({ ...base, feePerContract: 0, assignmentFee: 0, slippagePerShare: 0 }, expiredOtm()));
    expect(result.appliedParameters).toMatchObject({ feePerContract: 0, assignmentFee: 0, slippagePerShare: 0 });
    expect(result.summary.fees).toBe(0);
    expect(result.summary.totalPnl).toBeCloseTo(320, 9);
  });

  it('2. comisión distinta de 0: se resta una vez por contrato y queda declarada', () => {
    const zero = ok(simulateHistoricalPosition({ ...base, contracts: 2 }, expiredOtm()));
    const withFee = ok(simulateHistoricalPosition({ ...base, contracts: 2, feePerContract: 0.65 }, expiredOtm()));
    expect(withFee.appliedParameters).toMatchObject({ feePerContract: 0.65 });
    expect(withFee.summary.fees).toBeCloseTo(1.3, 9);
    expect(zero.summary.totalPnl - withFee.summary.totalPnl).toBeCloseTo(1.3, 9);
  });

  it('2b. comisión de asignación solo cuando hay asignación', () => {
    const noFee = ok(simulateHistoricalPosition(base, assigned()));
    const withFee = ok(simulateHistoricalPosition({ ...base, assignmentFee: 5 }, assigned()));
    expect(withFee.summary.exitReason).toBe('ASSIGNED');
    expect(noFee.summary.totalPnl - withFee.summary.totalPnl).toBeCloseTo(5, 9);
    const expired = ok(simulateHistoricalPosition({ ...base, assignmentFee: 5 }, expiredOtm()));
    expect(expired.summary.totalPnl).toBeCloseTo(320, 9);
  });

  it('4. deslizamiento distinto de 0: reduce la prima cobrada por acción y queda declarado', () => {
    const zero = ok(simulateHistoricalPosition(base, expiredOtm()));
    const slip = ok(simulateHistoricalPosition({ ...base, slippagePerShare: 0.05 }, expiredOtm()));
    expect(slip.appliedParameters).toMatchObject({ slippagePerShare: 0.05 });
    expect(zero.summary.totalPnl - slip.summary.totalPnl).toBeCloseTo(5, 9); // 0.05 × 100 acciones
  });
});

describe('C.5 · procedencia de la prima (BKT-06, BKT-33)', () => {
  it('5. prima de cierre diario observado: REAL con la misma fecha de entrada', () => {
    const result = ok(simulateHistoricalPosition(base, expiredOtm()));
    expect(result.summary.premiumSource).toBe('REAL');
    expect(result.summary.premiumPerShare).toBe(3.2);
    expect(result.daily[0]).toMatchObject({ date: ENTRY, optionValueSource: 'REAL' });
    expect(result.limitations).toContain('El cierre diario no es un precio ejecutable; el deslizamiento configurado aproxima el diferencial compra-venta.');
  });

  it('6. prima estimada: sin vela de entrada y política REAL_OR_ESTIMATED, se declara ESTIMATED', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [contract('PUT', 205, '2026-08-20', { '2026-06-25': 3 })] });
    const result = ok(simulateHistoricalPosition(base, dataset));
    expect(result.summary.premiumSource).toBe('ESTIMATED');
  });

  it('9. datos históricos faltantes: REAL_ONLY sin vela de entrada es UNAVAILABLE con causa, sin estimar', () => {
    const dataset = makeDataset({ from: FROM, to: TO, contracts: [contract('PUT', 205, '2026-08-20', { '2026-06-25': 3 })] });
    const result = simulateHistoricalPosition({ ...base, premiumPolicy: 'REAL_ONLY' }, dataset);
    expect(result.status).toBe('UNAVAILABLE');
  });
});

describe('C.5 · reglas del modo automático e integridad temporal (BKT-34, BKT-21)', () => {
  const synthetic: BacktestAutoRequestInput = {
    symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-01-01', end: '2025-12-31', premiumPolicy: 'ESTIMATED_ONLY',
    confluence: { enabled: false, cores: ['TECNICO', 'INDICADORES'], weights: {}, thresholdPct: 60 },
  };

  it('7. declara reglas aplicadas y no aplicadas, y que no es una evaluación completa de ESTRATEGIA_PROPIA', async () => {
    const result = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: '2024-01-01', to: '2026-01-30' })));
    expect(result.appliedParameters.strategyRules).toEqual(AUTOMATIC_STRATEGY_RULES);
    expect(AUTOMATIC_STRATEGY_RULES.notApplied.join(' ')).toContain('EP-09');
    expect(result.limitations).toContain(AUTOMATIC_PARTIAL_POLICY_LIMITATION);
    expect(BacktestAutoResultSchema.safeParse(result).success).toBe(true);
  });

  it('BKT-34-B. la declaración no altera la selección: dos ejecuciones dan operaciones idénticas', async () => {
    const dataset = makeDataset({ from: '2024-01-01', to: '2026-01-30' });
    const a = ok(await runAutomaticBacktest(synthetic, dataset));
    const b = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: '2024-01-01', to: '2026-01-30' })));
    expect(a.trades).toEqual(b.trades);
  });

  it('8. selección sin información futura: alterar cierres posteriores a una entrada no cambia esa entrada', async () => {
    const original = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: '2024-01-01', to: '2026-01-30' })));
    const first = original.trades[0]!;
    const future: Record<string, number> = {};
    // Cierres alterados solo DESPUÉS de la primera entrada.
    for (const d of ['2025-01-15', '2025-01-16', '2025-01-17', '2025-02-03', '2025-02-20']) future[d] = 400;
    const altered = ok(await runAutomaticBacktest(synthetic, makeDataset({ from: '2024-01-01', to: '2026-01-30', closes: future })));
    expect(altered.trades[0]).toMatchObject({ entryDate: first.entryDate, expiration: first.expiration, strike: first.strike, premiumPerShare: first.premiumPerShare });
  });
});

describe('C.5 · resultados y procedencia consistentes (BKT-36)', () => {
  it('10. la lista de contratos y los resultados declaran la regla de existencia por cotización reciente', async () => {
    const list = listEntryContracts({ symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', entryDate: ENTRY }, expiredOtm());
    expect(list.status === 'OK' && list.limitations.includes(EXISTENCE)).toBe(true);
    const single = ok(simulateHistoricalPosition(base, expiredOtm()));
    expect(single.limitations).toContain(EXISTENCE);
    expect(EXISTENCE).toContain('10 sesiones previas');
    expect(BacktestResultSchema.safeParse(single).success).toBe(true);
  });
});
