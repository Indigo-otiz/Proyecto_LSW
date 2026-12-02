/** Theta-only dyadic accumulation and validated transcendental enclosures.
 * Binary64 factors/products/sums are exact BigInt operations. Only division,
 * roots and series introduce intervals; no endpoint is a computed result.
 */
type Dyadic = Readonly<{ n: bigint; e: number }>;
export type Binary = Readonly<{ lower: Dyadic; upper: Dyadic; oppositeOf?: Binary }>;
export const THETA_PRECISIONS = Object.freeze([192, 384, 768, 1536, 3072, 4096] as const);
// Resource ceiling, not a theorem that every valid input is decidable.
export const MAX_THETA_PRECISION = 4096;
class UnresolvedTheta extends Error {}
const abs = (n: bigint) => n < 0n ? -n : n;
const length = (n: bigint) => abs(n).toString(2).length;
const zero: Dyadic = { n: 0n, e: 0 };
const top = (x: Dyadic) => x.n === 0n ? -Infinity : x.e + length(x.n) - 1;
function dyadic(n: bigint, e: number): Dyadic {
  if (n === 0n) return zero;
  const trailing = length(abs(n) & -abs(n)) - 1;
  return { n: n >> BigInt(trailing), e: e + trailing };
}
const negate = (x: Dyadic): Dyadic => ({ n: -x.n, e: x.e });
function add(a: Dyadic, b: Dyadic): Dyadic {
  if (a.n === 0n) return b;
  if (b.n === 0n) return a;
  const e = Math.min(a.e, b.e);
  return dyadic((a.n << BigInt(a.e - e)) + (b.n << BigInt(b.e - e)), e);
}
const multiply = (a: Dyadic, b: Dyadic) => dyadic(a.n * b.n, a.e + b.e);
const compare = (a: Dyadic, b: Dyadic) => {
  const difference = add(a, negate(b)).n;
  return difference > 0n ? 1 : difference < 0n ? -1 : 0;
};
const point = (x: Dyadic): Binary => ({ lower: x, upper: x });
const maximum = (values: Dyadic[]) => values.reduce((a, b) => compare(a, b) >= 0 ? a : b);
const minimum = (values: Dyadic[]) => values.reduce((a, b) => compare(a, b) <= 0 ? a : b);
const magnitude = (x: Binary) => maximum([dyadic(abs(x.lower.n), x.lower.e), dyadic(abs(x.upper.n), x.upper.e)]);
const isZero = (x: Binary) => x.lower.n === 0n && x.upper.n === 0n;
function roundedShift(n: bigint, shift: number): bigint {
  if (shift <= 0) return n << BigInt(-shift);
  if (shift > length(n)) return 0n;
  const sign = n < 0n ? -1n : 1n, positive = abs(n), bits = BigInt(shift);
  const high = positive >> bits, remainder = positive - (high << bits), half = 1n << (bits - 1n);
  return sign * (high + (remainder > half || remainder === half && (high & 1n) === 1n ? 1n : 0n));
}
function number(x: Dyadic): number {
  if (x.n === 0n) return 0;
  const exponent = top(x), quantum = exponent < -1022 ? -1074 : exponent - 52;
  if (quantum > 971) return x.n < 0n ? -Infinity : Infinity;
  const value = Number(roundedShift(x.n, quantum - x.e)) * 2 ** quantum;
  return value === 0 ? 0 : value;
}
function integerSqrt(n: bigint): bigint {
  if (n === 0n) return 0n;
  const size = length(n);
  let estimate = 1n << BigInt(Math.ceil(size / 2));
  // Newton from above; a conservative bit-length bound, no unbounded loop.
  for (let step = 0; step <= size; step++) {
    const next = (estimate + n / estimate) >> 1n;
    if (next >= estimate) return estimate;
    estimate = next;
  }
  throw new UnresolvedTheta();
}
const constants = new Map<number, { ln2: Binary; normalizer: Binary }>();

export class ThetaArithmetic {
  private inputs = new Map<number, Binary>();
  private exponentials = new Map<Binary, Binary>();
  private exactExponentials = new Map<string, Binary>();
  constructor(readonly bits: number) {
    if (!Number.isSafeInteger(bits) || bits <= 0 || bits > MAX_THETA_PRECISION
      || !(THETA_PRECISIONS as readonly number[]).includes(bits)) throw new Error('Invalid Theta precision');
  }
  from(value: number): Binary {
    if (!Number.isFinite(value)) throw new Error('Nonfinite Theta operand');
    value = value === 0 ? 0 : value;
    const stored = this.inputs.get(value);
    if (stored) return stored;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    const raw = view.getBigUint64(0), exponent = Number((raw >> 52n) & 2047n);
    const fraction = raw & ((1n << 52n) - 1n);
    const n = (raw >> 63n ? -1n : 1n) * (exponent === 0 ? fraction : fraction + (1n << 52n));
    const result = point(dyadic(n, exponent === 0 ? -1074 : exponent - 1075));
    this.inputs.set(value, result);
    return result;
  }
  neg(x: Binary): Binary {
    return x.oppositeOf ?? { lower: negate(x.upper), upper: negate(x.lower), oppositeOf: x };
  }
  add(a: Binary, b: Binary): Binary {
    // Same originating expression, not coincident rounded endpoints.
    if (a === b.oppositeOf || b === a.oppositeOf) return this.from(0);
    if (isZero(a)) return b;
    if (isZero(b)) return a;
    return { lower: add(a.lower, b.lower), upper: add(a.upper, b.upper) };
  }
  sum(a: Binary, b: Binary): Binary { return this.add(a, b); }
  sub(a: Binary, b: Binary): Binary { return this.add(a, this.neg(b)); }
  mul(a: Binary, b: Binary): Binary {
    if (isZero(a) || isZero(b)) return this.from(0);
    const products = [multiply(a.lower, b.lower), multiply(a.lower, b.upper), multiply(a.upper, b.lower), multiply(a.upper, b.upper)];
    return { lower: minimum(products), upper: maximum(products) };
  }
  square(x: Binary): Binary {
    const endpoints = [multiply(x.lower, x.lower), multiply(x.upper, x.upper)];
    return { lower: compare(x.lower, zero) <= 0 && compare(x.upper, zero) >= 0 ? zero : minimum(endpoints), upper: maximum(endpoints) };
  }
  private quotient(a: Dyadic, b: Dyadic): Binary {
    if (a.n === 0n) return this.from(0);
    const e = top(a) - top(b) - this.bits;
    const shift = a.e - b.e - e;
    let numerator = b.n < 0n ? -a.n : a.n, denominator = abs(b.n);
    if (shift >= 0) numerator <<= BigInt(shift); else denominator <<= BigInt(-shift);
    const q = numerator / denominator, remainder = numerator % denominator;
    return { lower: dyadic(q - (remainder !== 0n && numerator < 0n ? 1n : 0n), e),
      upper: dyadic(q + (remainder !== 0n && numerator > 0n ? 1n : 0n), e) };
  }
  div(a: Binary, b: Binary): Binary {
    if (compare(b.lower, zero) <= 0 && compare(b.upper, zero) >= 0) throw new UnresolvedTheta();
    if (isZero(a)) return this.from(0);
    const values = [this.quotient(a.lower, b.lower), this.quotient(a.lower, b.upper), this.quotient(a.upper, b.lower), this.quotient(a.upper, b.upper)];
    return { lower: minimum(values.map(x => x.lower)), upper: maximum(values.map(x => x.upper)) };
  }
  /** Conservative enclosure, also used for the analytically bounded series tail. */
  private widen(x: Binary, radius: Dyadic): Binary {
    return { lower: add(x.lower, negate(radius)), upper: add(x.upper, radius) };
  }
  private small(radius: Dyadic, sum: Binary): boolean {
    return radius.n === 0n || top(radius) < top(magnitude(sum)) - this.bits - 8;
  }
  /** Bound rational series state only. Exact model factors/sums never use this.
   * Outward rounding retains the discarded uncertainty and prevents powers
   * of interval constants from accumulating a quadratic mantissa size.
   */
  private compact(x: Binary): Binary {
    const directed = (d: Dyadic, upper: boolean): Dyadic => {
      const shift = Math.max(0, length(d.n) - this.bits - 8);
      if (shift === 0) return d;
      const bits = BigInt(shift), low = d.n >> bits;
      const remainder = d.n - (low << bits);
      return dyadic(low + (upper && remainder !== 0n ? 1n : 0n), d.e + shift);
    };
    return { lower: directed(x.lower, false), upper: directed(x.upper, true) };
  }
  private atanInverse(denominator: number): Binary {
    const x = this.div(this.from(1), this.from(denominator)), square = this.neg(this.square(x));
    let power = x, sum = x;
    for (let degree = 3; degree <= 2 * this.bits + 1; degree += 2) {
      power = this.compact(this.mul(power, square));
      sum = this.add(sum, this.div(power, this.from(degree)));
      const next = this.div(this.mul(power, square), this.from(degree + 2));
      const tail = magnitude(next); // Alternating series remainder <= next term.
      if (this.small(tail, sum)) return this.widen(sum, tail);
    }
    throw new UnresolvedTheta();
  }
  private atanhThird(): Binary {
    const x = this.div(this.from(1), this.from(3)), square = this.square(x);
    let power = x, sum = x;
    for (let degree = 3; degree <= 2 * this.bits + 1; degree += 2) {
      power = this.compact(this.mul(power, square));
      sum = this.add(sum, this.div(power, this.from(degree)));
      const next = this.div(this.mul(power, square), this.from(degree + 2));
      const tail = multiply({ n: 2n, e: 0 }, magnitude(next)); // geometric ratio 1/9 <1/2
      if (this.small(tail, sum)) return this.mul(this.from(2), this.widen(sum, tail));
    }
    throw new UnresolvedTheta();
  }
  /** log ratio through 2*atanh(u). For |u|<=1/2, the omitted
   * positive-power series is bounded by twice the next term. */
  private twiceAtanh(x: Binary): Binary {
    if (isZero(x)) return this.from(0);
    if (compare(magnitude(x), this.from(.5).upper) > 0) throw new UnresolvedTheta();
    const squared = this.square(x);
    let power = x, sum = x;
    for (let degree = 3; degree <= 2 * this.bits + 1; degree += 2) {
      power = this.compact(this.mul(power, squared));
      sum = this.add(sum, this.div(power, this.from(degree)));
      const next = this.div(this.mul(power, squared), this.from(degree + 2));
      const tail = multiply({ n: 2n, e: 0 }, magnitude(next));
      if (this.small(tail, sum)) return this.mul(this.from(2), this.widen(sum, tail));
    }
    throw new UnresolvedTheta();
  }
  log(x: Binary): Binary {
    if (compare(x.lower, zero) <= 0) throw new UnresolvedTheta();
    const endpoint = (value: Dyadic): Binary => {
      const k = top(value), y = point(dyadic(value.n, value.e - k));
      const u = this.div(this.sub(y, this.from(1)), this.add(y, this.from(1)));
      return this.add(this.mul(this.from(k), this.mathematicalConstants().ln2), this.twiceAtanh(u));
    };
    return { lower: endpoint(x.lower).lower, upper: endpoint(x.upper).upper };
  }
  /** Same real log(S/K); retain neighboring original inputs without first
   * constructing a binary64 quotient, logarithm or rounded carry. */
  logRatio(numerator: Binary, denominator: Binary): Binary {
    if (compare(numerator.lower, zero) <= 0 || compare(denominator.lower, zero) <= 0) throw new UnresolvedTheta();
    if (numerator === denominator) return this.from(0);
    const half = this.from(.5);
    if (compare(numerator.lower, multiply(denominator.upper, half.upper)) >= 0
      && compare(multiply(numerator.upper, half.upper), denominator.lower) <= 0)
      return this.twiceAtanh(this.div(this.sub(numerator, denominator), this.add(numerator, denominator)));
    return this.sub(this.log(numerator), this.log(denominator));
  }
  private mathematicalConstants() {
    let stored = constants.get(this.bits);
    if (!stored) {
      const pi = this.sub(this.mul(this.from(16), this.atanInverse(5)), this.mul(this.from(4), this.atanInverse(239)));
      stored = { ln2: this.atanhThird(), normalizer: this.sqrt(this.mul(this.from(2), pi)) };
      constants.set(this.bits, stored);
    }
    return stored;
  }
  sqrt(x: Binary): Binary {
    if (compare(x.lower, zero) < 0) throw new UnresolvedTheta();
    if (isZero(x)) return this.from(0);
    const root = (value: Dyadic): Binary => {
      if (value.n === 0n) return this.from(0);
      const e = Math.floor(top(value) / 2) - this.bits, shift = value.e - 2 * e;
      const scaled = shift >= 0 ? value.n << BigInt(shift) : value.n >> BigInt(-shift);
      const n = integerSqrt(scaled);
      const exact = shift >= 0 ? n * n === scaled : (n * n << BigInt(-shift)) === value.n;
      return { lower: dyadic(n, e), upper: dyadic(n + (exact ? 0n : 1n), e) };
    };
    return { lower: root(x.lower).lower, upper: root(x.upper).upper };
  }
  exp(x: Binary): Binary {
    const exactKey = compare(x.lower, x.upper) === 0 ? `${x.lower.n}:${x.lower.e}` : undefined;
    const cached = this.exponentials.get(x) ?? (exactKey === undefined ? undefined : this.exactExponentials.get(exactKey));
    if (cached) return cached;
    if (isZero(x)) return this.from(1);
    const cutoff = this.from(16 * 1074 * Math.LN2);
    // e^x < 2^-16384 for x < -16384 (ln(2)<1). Preserve a positive
    // upper bound: even a tiny discarded term could decide a midpoint.
    if (compare(x.upper, this.from(-16384).upper) < 0) {
      const result = { lower: zero, upper: { n: 1n, e: -16384 } };
      this.exponentials.set(x, result);
      if (exactKey !== undefined) this.exactExponentials.set(exactKey, result);
      return result;
    }
    if (compare(x.lower, cutoff.lower) > 0) throw new UnresolvedTheta();
    const middle = dyadic(add(x.lower, x.upper).n, add(x.lower, x.upper).e - 1);
    const k = Math.round(number(middle) / Math.LN2);
    if (!Number.isSafeInteger(k) || Math.abs(k) >= 2 ** 15) throw new UnresolvedTheta();
    const remainder = this.sub(x, this.mul(this.from(k), this.mathematicalConstants().ln2));
    if (compare(magnitude(remainder), this.from(1).upper) > 0) throw new UnresolvedTheta();
    let term = this.from(1), sum = term;
    for (let degree = 1; degree <= this.bits; degree++) {
      term = this.div(this.mul(term, remainder), this.from(degree));
      sum = this.add(sum, term);
      const next = this.div(this.mul(term, remainder), this.from(degree + 1));
      const tail = multiply({ n: 2n, e: 0 }, magnitude(next)); // |remainder|<=1; successive ratios<=1/2
      if (this.small(tail, sum)) {
        const bounded = this.widen(sum, tail);
        const result = { lower: dyadic(bounded.lower.n, bounded.lower.e + k), upper: dyadic(bounded.upper.n, bounded.upper.e + k) };
        this.exponentials.set(x, result);
        if (exactKey !== undefined) this.exactExponentials.set(exactKey, result);
        return result;
      }
    }
    throw new UnresolvedTheta();
  }
  pdf(x: Binary): Binary {
    return this.div(this.exp(this.neg(this.div(this.square(x), this.from(2)))), this.mathematicalConstants().normalizer);
  }
  private normalTailAt(value: Dyadic): Binary {
    const x = point(value);
    if (compare(value, this.from(4).upper) <= 0) {
      if (value.n === 0n) return this.from(.5);
      const negativeHalfSquare = this.neg(this.div(this.square(x), this.from(2)));
      let power = x, sum = x;
      for (let degree = 1; degree <= 2 * this.bits; degree++) {
        power = this.div(this.mul(power, negativeHalfSquare), this.from(degree));
        sum = this.add(sum, this.div(power, this.from(2 * degree + 1)));
        const next = this.div(this.div(this.mul(power, negativeHalfSquare), this.from(degree + 1)), this.from(2 * degree + 3));
        const tail = multiply({ n: 2n, e: 0 }, magnitude(next));
        // Subsequent absolute ratios <= |x²/2|/(degree+2) <= 1/2.
        if (compare(multiply(magnitude(negativeHalfSquare), { n: 2n, e: 0 }), this.from(degree + 2).lower) <= 0
          && this.small(tail, sum))
          return this.sub(this.from(.5), this.div(this.widen(sum, tail), this.mathematicalConstants().normalizer));
      }
      throw new UnresolvedTheta();
    }
    // Laplace/Mills convergents: integration by parts gives positive tails
    // a_n=n/(x+a_(n+1)). Even convergents bound above, odd below.
    let previousA = x, olderA = this.from(1), previousB = this.from(1), olderB = this.from(0);
    let lower = zero, upper = this.div(previousB, previousA).upper;
    for (let degree = 1; degree <= 2 * this.bits; degree++) {
      const coefficient = this.from(degree);
      const A = this.compact(this.add(this.mul(x, previousA), this.mul(coefficient, olderA)));
      const B = this.compact(this.add(this.mul(x, previousB), this.mul(coefficient, olderB)));
      olderA = previousA; previousA = A; olderB = previousB; previousB = B;
      const convergent = this.div(B, A);
      if (degree % 2 === 0) upper = minimum([upper, convergent.upper]);
      else lower = maximum([lower, convergent.lower]);
      if (compare(lower, upper) > 0) throw new UnresolvedTheta();
      const ratio = { lower, upper }, width = add(upper, negate(lower));
      // A work target only; the final Theta endpoints alone certify a result.
      if (top(width) < top(magnitude(ratio)) - this.bits + 32 || degree === 2 * this.bits)
        return this.mul(this.pdf(x), ratio);
    }
    throw new UnresolvedTheta();
  }
  cdf(x: Binary): Binary {
    const endpoint = (value: Dyadic): Binary => {
      const tail = this.normalTailAt(dyadic(abs(value.n), value.e));
      return value.n < 0n ? tail : this.sub(this.from(1), tail);
    };
    if (compare(x.lower, x.upper) === 0) return endpoint(x.lower);
    const lower = endpoint(x.lower).lower, upper = endpoint(x.upper).upper;
    // Intersect with the mathematically proven probability range.
    return { lower: maximum([zero, lower]), upper: minimum([this.from(1).upper, upper]) };
  }
  /** F in I=W*phi(m/W)*F. Uses exact m and W², not a rounded c*W. */
  localNormalFactor(m: Binary, squaredWidth: Binary): Binary {
    const linear = this.neg(this.div(m, this.from(2)));
    const twiceQuadratic = this.neg(this.div(squaredWidth, this.from(4)));
    const s = this.add(point(magnitude(linear)), this.div(squaredWidth, this.from(8)));
    if (compare(s.upper, this.from(.5).upper) > 0) throw new UnresolvedTheta();
    let previous = this.from(1), current = linear, sum = previous, tailTerm = s;
    for (let degree = 2; degree <= 2 * this.bits; degree++) {
      const next = this.div(this.add(this.mul(linear, current), this.mul(twiceQuadratic, previous)), this.from(degree));
      previous = current; current = next;
      if (degree % 2 === 0) {
        sum = this.add(sum, this.div(current, this.from(degree + 1)));
        tailTerm = this.div(this.mul(tailTerm, s), this.from(degree / 2 + 1));
        // All polynomial degrees>N come from exp-series powers>floor(N/2).
        const tail = multiply({ n: 2n, e: 0 }, magnitude(tailTerm));
        if (this.small(tail, sum)) return this.widen(sum, tail);
      }
    }
    throw new UnresolvedTheta();
  }
  atMost(a: Binary, b: Binary): boolean { return compare(a.upper, b.lower) <= 0; }
  /** Exact dyadic upper bound on |x|, used only to prove series eligibility. */
  absolute(x: Binary): Binary { return point(magnitude(x)); }
  /** A public number is proven only when both directed endpoints round alike. */
  number(x: Binary): number {
    const lower = number(x.lower), upper = number(x.upper);
    if (!Object.is(lower, upper)) throw new UnresolvedTheta();
    return lower;
  }
}

/** Six finite stages. NaN is internal only: normalizeMetric makes Theta INVALID_DATA.
 * Unexpected errors still propagate to the existing global DomainFailure handler.
 */
export function jointTheta(evaluate: (arithmetic: ThetaArithmetic) => Binary): number {
  for (const bits of THETA_PRECISIONS) {
    const arithmetic = new ThetaArithmetic(bits);
    try { return arithmetic.number(evaluate(arithmetic)); }
    catch (error) { if (!(error instanceof UnresolvedTheta)) throw error; }
  }
  return NaN;
}
