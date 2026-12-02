import type { HistoricalDataset, OptionContractInfo, UnderlyingBar } from '../../projects/packages/quant-core/src/backtesting/market.js';

const DAY_MS = 86_400_000;
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Días hábiles (lunes a viernes) entre `from` y `to`, ambos incluidos. */
export function weekdays(from: string, to: string, skip: readonly string[] = []): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && !skip.includes(d)) out.push(d);
  }
  return out;
}

export interface ContractFixture extends OptionContractInfo {
  bars: Record<string, number>;
}

export interface DatasetOptions {
  from: string;
  to: string;
  base?: number;
  /** Cierres fijos por fecha (tienen prioridad sobre la serie). */
  closes?: Record<string, number>;
  skip?: string[];
  contracts?: ContractFixture[];
  symbol?: string;
}

/** Serie determinista con oscilación suave, para que la volatilidad realizada no sea cero. */
export function makeDataset(options: DatasetOptions): HistoricalDataset {
  const base = options.base ?? 212;
  const dates = weekdays(options.from, options.to, options.skip);
  const underlying: UnderlyingBar[] = dates.map((date, i) => {
    const close = options.closes?.[date] ?? Number((base * (1 + 0.012 * Math.sin(i / 2))).toFixed(2));
    return { date, open: close, high: close * 1.005, low: close * 0.995, close, volume: 1_000_000 };
  });
  const contracts = options.contracts ?? [];
  return {
    symbol: options.symbol ?? 'AAPL',
    underlying,
    contracts: contracts.map(({ bars: _bars, ...info }) => info),
    optionBars: Object.fromEntries(contracts.map((c) => [c.contractSymbol, Object.entries(c.bars).map(([date, close]) => ({ date, close }))])),
    candlesSource: 'FIXTURE',
    provider: 'FIXTURE',
    stockFeed: 'iex',
  };
}

export const occ = (type: 'CALL' | 'PUT', strike: number, expiration: string) =>
  `AAPL${expiration.slice(2, 4)}${expiration.slice(5, 7)}${expiration.slice(8, 10)}${type === 'CALL' ? 'C' : 'P'}${String(Math.round(strike * 1000)).padStart(8, '0')}`;

export function contract(type: 'CALL' | 'PUT', strike: number, expiration: string, bars: Record<string, number>): ContractFixture {
  return { contractSymbol: occ(type, strike, expiration), optionType: type, strike, expiration, bars };
}
