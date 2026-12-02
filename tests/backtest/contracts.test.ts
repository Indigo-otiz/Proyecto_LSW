import { describe, expect, it } from 'vitest';
import {
  BacktestAutoRequestSchema,
  BacktestAutoResultSchema,
  BacktestContractsResponseSchema,
  BacktestRequestSchema,
  BacktestResultSchema,
  pickBacktestReason,
} from '@sixseven/contracts';

const singleBase = {
  symbol: 'aapl',
  strategy: 'COVERED_CALL',
  entryDate: '2026-07-01',
  expiration: '2026-08-21',
  strike: 230,
  contracts: 1,
  premiumPolicy: 'REAL_OR_ESTIMATED',
} as const;

describe('BKT-01 solicitud de posición única', () => {
  it('BKT-01-A acepta la solicitud y declara los valores por defecto', () => {
    const parsed = BacktestRequestSchema.parse(singleBase);
    expect(parsed.symbol).toBe('AAPL');
    expect(parsed).toMatchObject({
      feePerContract: 0,
      assignmentFee: 0,
      slippagePerShare: 0,
      riskFreeRate: 0.04,
      realizedVolSessions: 20,
      strikeBand: 0.3,
    });
    expect(parsed.exitDate).toBeUndefined();
    expect(parsed.takeProfit).toBeUndefined();
  });

  it.each([
    ['vencimiento igual a la entrada', { expiration: '2026-07-01' }, 'expiration'],
    ['vencimiento anterior a la entrada', { expiration: '2026-06-30' }, 'expiration'],
    ['cierre anticipado fuera del periodo', { exitDate: '2026-08-21' }, 'exitDate'],
    ['cierre anticipado igual a la entrada', { exitDate: '2026-07-01' }, 'exitDate'],
    ['strike no positivo', { strike: 0 }, 'strike'],
    ['contratos en cero', { contracts: 0 }, 'contracts'],
    ['contratos fraccionarios', { contracts: 1.5 }, 'contracts'],
    ['más de 10 contratos', { contracts: 11 }, 'contracts'],
    ['objetivo de recompra en 1', { takeProfit: 1 }, 'takeProfit'],
    ['objetivo de recompra en 0', { takeProfit: 0 }, 'takeProfit'],
    ['fecha de calendario inexistente', { entryDate: '2026-02-30' }, 'entryDate'],
  ])('BKT-01-B rechaza %s con la ruta del campo', (_name, patch, path) => {
    const result = BacktestRequestSchema.safeParse({ ...singleBase, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === path)).toBe(true);
  });

  it('BKT-01-B acepta un cierre anticipado dentro del periodo', () => {
    expect(BacktestRequestSchema.safeParse({ ...singleBase, exitDate: '2026-08-07', takeProfit: 0.5 }).success).toBe(true);
  });
});

const autoBase = { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', start: '2025-01-01', end: '2025-12-31', contracts: 1 } as const;

describe('BKT-19 solicitud automática', () => {
  it('BKT-19-A declara bandas, filtro y política técnica por defecto', () => {
    const parsed = BacktestAutoRequestSchema.parse(autoBase);
    expect(parsed).toMatchObject({ dteMin: 30, dteMax: 45, deltaMin: -0.35, deltaMax: -0.2, maxContractsPerRun: 2000 });
    expect(parsed.confluence).toEqual({ enabled: true, cores: ['TECNICO', 'INDICADORES'], weights: { TECNICO: 1, INDICADORES: 1 }, thresholdPct: 60 });
    expect(parsed.technicalPolicy).toMatchObject({ id: 'BKT-DEFAULT', version: '1', pivotLeft: 3, pivotRight: 3, levelToleranceFraction: 0.01, ccMaxDistanceFraction: 0.05 });
    expect(parsed.indicatorsPolicy.freshnessLimitSeconds).toBe(86_400);
  });

  it('BKT-19-A usa la banda de delta CC cuando la estrategia es COVERED_CALL', () => {
    const parsed = BacktestAutoRequestSchema.parse({ ...autoBase, strategy: 'COVERED_CALL' });
    expect([parsed.deltaMin, parsed.deltaMax]).toEqual([0.2, 0.35]);
  });

  it.each([
    ['ventana de más de 2 años', { end: '2027-01-03' }, 'end'],
    ['ventana invertida', { end: '2024-12-31' }, 'end'],
    ['umbral fuera de [0, 100]', { confluence: { thresholdPct: 101 } }, 'confluence'],
    ['banda de DTE invertida', { dteMin: 50, dteMax: 30 }, 'dteMin'],
    ['banda de delta invertida', { deltaMin: -0.2, deltaMax: -0.35 }, 'deltaMin'],
    ['delta positiva para un PUT', { deltaMin: 0.2, deltaMax: 0.35 }, 'deltaMin'],
  ])('BKT-19-B rechaza %s', (_name, patch, path) => {
    const result = BacktestAutoRequestSchema.safeParse({ ...autoBase, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === path)).toBe(true);
  });
});

describe('Resultados y precedencia', () => {
  it('acepta respuestas UNAVAILABLE con causa y rechaza causas desconocidas', () => {
    const unavailable = { status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY', message: 'Sin historia de opciones' };
    expect(BacktestResultSchema.safeParse(unavailable).success).toBe(true);
    expect(BacktestAutoResultSchema.safeParse(unavailable).success).toBe(true);
    expect(BacktestContractsResponseSchema.safeParse(unavailable).success).toBe(true);
    expect(BacktestResultSchema.safeParse({ ...unavailable, reasonCode: 'OTHER' }).success).toBe(false);
  });

  it('BKT-29 elige la causa de mayor precedencia', () => {
    expect(pickBacktestReason(['NO_REAL_PREMIUM', 'NO_OPTION_HISTORY', 'CONTRACT_NOT_AVAILABLE'])).toBe('NO_OPTION_HISTORY');
    expect(pickBacktestReason(['NO_OPTION_HISTORY', 'CORPORATE_ACTION_IN_WINDOW'])).toBe('CORPORATE_ACTION_IN_WINDOW');
    expect(pickBacktestReason(['DATA_INCOMPLETE', 'RATE_LIMITED'])).toBe('RATE_LIMITED');
    expect(pickBacktestReason([])).toBeUndefined();
  });
});
