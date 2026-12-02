/**
 * [IND-15-C] Oráculos independientes con periodos no predeterminados (design D9). Las expectativas se calculan con
 * bucles escritos aquí, sin llamar a las funciones productivas; tolerancia de C04.
 */
import type { Candle } from '@sixseven/contracts';
import { describe, expect, it } from 'vitest';
import { calculateAdx } from './adx.js';
import { calculateBollinger } from './bollinger.js';
import { calculateMacd } from './macd.js';
import { calculateEmaTrend } from './movingAverages.js';
import { calculateRsi } from './rsi.js';

function close(actual: number | null | undefined, expected: number | null) {
  if (expected === null) { expect(actual ?? null).toBeNull(); return; }
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1e-10 + 1e-9 * Math.abs(expected));
}

/** Serie D9 (a): cierres sinusoidales con deriva, apertura = cierre anterior. */
function series(length = 260): Candle[] {
  const out: Candle[] = [];
  let previous = 0;
  for (let t = 0; t < length; t++) {
    const c = 100 + 10 * Math.sin(t / 7) + 0.05 * t;
    const o = t === 0 ? c : previous;
    const ts = Date.parse('2026-01-02T00:00:00Z') + t * 86_400_000;
    out.push({ timestamp: new Date(ts).toISOString(), time: ts / 1000, open: o, close: c, volume: 1000,
      high: Math.max(o, c) + 1 + 0.5 * Math.abs(Math.sin(t / 3)), low: Math.min(o, c) - 1 - 0.5 * Math.abs(Math.cos(t / 5)) });
    previous = c;
  }
  return out;
}

function oracleEma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  if (values.length < n) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i]!;
  let ema = sum / n;
  out[n - 1] = ema;
  const a = 2 / (n + 1);
  for (let i = n; i < values.length; i++) { ema = a * values[i]! + (1 - a) * ema; out[i] = ema; }
  return out;
}

function oracleRsi(c: number[], n: number): (number | null)[] {
  const out: (number | null)[] = c.map(() => null);
  let g = 0; let l = 0;
  for (let i = 1; i <= n; i++) { const d = c[i]! - c[i - 1]!; g += Math.max(d, 0); l += Math.max(-d, 0); }
  g /= n; l /= n;
  const rsi = (gg: number, ll: number) => (gg === 0 && ll === 0 ? 50 : ll === 0 ? 100 : gg === 0 ? 0 : 100 - 100 / (1 + gg / ll));
  out[n] = rsi(g, l);
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i]! - c[i - 1]!;
    g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = rsi(g, l);
  }
  return out;
}

function oracleAdx(k: Candle[], n: number) {
  const tr: number[] = [0]; const p: number[] = [0]; const m: number[] = [0];
  for (let i = 1; i < k.length; i++) {
    const up = k[i]!.high - k[i - 1]!.high; const dn = k[i - 1]!.low - k[i]!.low;
    tr.push(Math.max(k[i]!.high - k[i]!.low, Math.abs(k[i]!.high - k[i - 1]!.close), Math.abs(k[i]!.low - k[i - 1]!.close)));
    p.push(up > dn && up > 0 ? up : 0); m.push(dn > up && dn > 0 ? dn : 0);
  }
  const smooth = (x: number[]) => {
    const s: (number | null)[] = x.map(() => null);
    let acc = 0; for (let i = 1; i <= n; i++) acc += x[i]!;
    let v = acc / n; s[n] = v;
    for (let i = n + 1; i < x.length; i++) { v = (v * (n - 1) + x[i]!) / n; s[i] = v; }
    return s;
  };
  const st = smooth(tr); const sp = smooth(p); const sm = smooth(m);
  const dx: (number | null)[] = k.map(() => null);
  const plusDi: (number | null)[] = k.map(() => null);
  for (let i = n; i < k.length; i++) {
    const pd = st[i] === 0 ? 0 : 100 * sp[i]! / st[i]!; const md = st[i] === 0 ? 0 : 100 * sm[i]! / st[i]!;
    plusDi[i] = pd; dx[i] = pd + md === 0 ? 0 : 100 * Math.abs(pd - md) / (pd + md);
  }
  const adx: (number | null)[] = k.map(() => null);
  let acc = 0; for (let i = n; i < 2 * n; i++) acc += dx[i]!;
  let v = acc / n; adx[2 * n - 1] = v;
  for (let i = 2 * n; i < k.length; i++) { v = (v * (n - 1) + dx[i]!) / n; adx[i] = v; }
  return { plusDi, dx, adx };
}

function oracleBollinger(c: number[], n: number, mult: number) {
  const upper: (number | null)[] = c.map(() => null); const lower: (number | null)[] = c.map(() => null);
  for (let i = n - 1; i < c.length; i++) {
    let s = 0; for (let j = i - n + 1; j <= i; j++) s += c[j]!;
    const mean = s / n;
    let q = 0; for (let j = i - n + 1; j <= i; j++) q += (c[j]! - mean) ** 2;
    const sd = Math.sqrt(q / n);
    upper[i] = mean + mult * sd; lower[i] = mean - mult * sd;
  }
  return { upper, lower };
}

/** Serie D9 (b): la (a) con un tramo plano de 30 velas (t = 100..129) y un gap de +8 % desde t = 150. */
function seriesB(length = 260): Candle[] {
  const out: Candle[] = [];
  let previous = 0;
  for (let t = 0; t < length; t++) {
    const flat = t >= 100 && t < 130;
    const k = t >= 150 ? 1.08 : 1;
    const c = flat ? 100 : (100 + 10 * Math.sin(t / 7) + 0.05 * t) * k;
    const o = t === 0 ? c : previous;
    const ts = Date.parse('2026-01-02T00:00:00Z') + t * 86_400_000;
    out.push({ timestamp: new Date(ts).toISOString(), time: ts / 1000, open: o, close: c, volume: 1000,
      high: flat && o === c ? c : Math.max(o, c) + 1 + 0.5 * Math.abs(Math.sin(t / 3)),
      low: flat && o === c ? c : Math.min(o, c) - 1 - 0.5 * Math.abs(Math.cos(t / 5)) });
    previous = c;
  }
  return out;
}

const SERIES_D9 = { a: series(), b: seriesB() } as const;
const PROBES = {
  a: [0, 8, 9, 10, 14, 19, 20, 27, 28, 29, 99, 100, 150, 259],
  // Dentro del tramo plano, a su salida y alrededor del gap.
  b: [0, 9, 10, 19, 20, 99, 100, 101, 110, 120, 128, 129, 130, 131, 140, 149, 150, 151, 152, 259],
} as const;

for (const name of ['a', 'b'] as const) {
const candles = SERIES_D9[name];
const closes = candles.map((k) => k.close);
const probe = PROBES[name];

describe(`IND-15-C oráculos con parámetros no predeterminados · serie D9 (${name})`, () => {
  it('EMA 10/30/100', () => {
    const got = calculateEmaTrend(closes, 10, 30, 100);
    for (const [key, n] of [['short', 10], ['medium', 30], ['long', 100]] as const) {
      const want = oracleEma(closes, n);
      for (const i of probe) close(got[key][i], want[i]!);
    }
  });

  it('MACD 8/21/5', () => {
    const got = calculateMacd(closes, 8, 21, 5);
    const f = oracleEma(closes, 8); const s = oracleEma(closes, 21);
    const macd = closes.map((_, i) => (i >= 20 ? f[i]! - s[i]! : null));
    const signalValid = oracleEma(macd.slice(20) as number[], 5);
    const signal = closes.map((_, i) => (i >= 20 ? signalValid[i - 20]! : null));
    for (const i of [...probe, 23, 24, 25]) {
      close(got.macd[i], macd[i]!);
      close(got.signal[i], signal[i]!);
      close(got.histogram[i], signal[i] === null ? null : macd[i]! - signal[i]!);
    }
    expect(got.signal[23]).toBeNull();
    expect(got.signal[24]).not.toBeNull();
  });

  it('RSI 10', () => {
    const got = calculateRsi(closes, 10);
    const want = oracleRsi(closes, 10);
    for (const i of probe) close(got[i], want[i]!);
  });

  it('ADX 10', () => {
    const got = calculateAdx(candles, 10);
    const want = oracleAdx(candles, 10);
    for (const i of probe) {
      close(got.plusDi[i], want.plusDi[i]!);
      close(got.dx[i], want.dx[i]!);
      close(got.adx[i], want.adx[i]!);
    }
    expect(got.adx[18]).toBeNull();
    expect(got.adx[19]).not.toBeNull();
  });

  it('Bollinger 15 con multiplicador 2.5', () => {
    const got = calculateBollinger(closes, 15, 2.5);
    const want = oracleBollinger(closes, 15, 2.5);
    for (const i of [...probe, 13, 14]) { close(got.upper[i], want.upper[i]!); close(got.lower[i], want.lower[i]!); }
  });

  it('rechaza periodos inválidos en los cálculos', () => {
    expect(() => calculateRsi(closes, 1)).toThrow(RangeError);
    expect(() => calculateAdx(candles, 1)).toThrow(RangeError);
    expect(() => calculateBollinger(closes, 20, 0)).toThrow(RangeError);
    expect(() => calculateMacd(closes, 26, 12, 9)).toThrow(RangeError);
  });
});
}
