import { z } from 'zod';

export const TimeframeSchema = z.enum(['1Min', '5Min', '15Min', '1Hour', '1Day']);
export type Timeframe = z.infer<typeof TimeframeSchema>;

export const CandleSchema = z.strictObject({
  timestamp: z.string().datetime({ offset: true }),
  time: z.number().int().positive(), // Unix timestamp en segundos (para Lightweight Charts)
  open: z.number().positive(),
  high: z.number().positive(),
  low: z.number().positive(),
  close: z.number().positive(),
  volume: z.number().nonnegative(),
  vwap: z.number().positive().optional(),
  trades: z.number().nonnegative().optional(),
});
export type Candle = z.infer<typeof CandleSchema>;

export const CandlesRequestSchema = z
  .strictObject({
    symbol: z.string().trim().min(1).toUpperCase(),
    timeframe: TimeframeSchema.default('1Day'),
    start: z.string().datetime({ offset: true }).optional(),
    end: z.string().datetime({ offset: true }).optional(),
    limit: z.number().int().min(1).max(1000).default(100),
  })
  .refine((data) => !data.start || !data.end || new Date(data.start).getTime() <= new Date(data.end).getTime(), {
    message: 'start date must be before or equal to end date',
    path: ['start'],
  });
export type CandlesRequest = z.infer<typeof CandlesRequestSchema>;

export const CandlesResponseSchema = z.strictObject({
  symbol: z.string().trim().min(1).toUpperCase(),
  timeframe: TimeframeSchema,
  bars: z.array(CandleSchema),
  count: z.number().int().nonnegative(),
  source: z.enum(['ALPACA', 'CACHE', 'FALLBACK']),
  asOf: z.string().datetime({ offset: true }),
});
export type CandlesResponse = z.infer<typeof CandlesResponseSchema>;

export function normalizeAlpacaBar(raw: {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  vw?: number;
  n?: number;
}): Candle {
  const time = Math.floor(new Date(raw.t).getTime() / 1000);
  const candle: Candle = {
    timestamp: new Date(raw.t).toISOString(),
    time,
    open: Number(raw.o),
    high: Number(raw.h),
    low: Number(raw.l),
    close: Number(raw.c),
    volume: Number(raw.v),
    ...(raw.vw !== undefined && Number.isFinite(raw.vw) ? { vwap: Number(raw.vw) } : {}),
    ...(raw.n !== undefined && Number.isFinite(raw.n) ? { trades: Number(raw.n) } : {}),
  };
  return CandleSchema.parse(candle);
}
