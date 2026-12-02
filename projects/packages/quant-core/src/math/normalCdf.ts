import { unavailable, type DomainFailure } from '@sixseven/contracts/common';

/** Mathematical coefficients only: Cephes (Stephen L. Moshier), XSF reference
 * b3b55dbe6f06cb74891a39631945be870dbbdc21, include/xsf/cephes/ndtr.h.
 * Reference UTF-8 SHA-256: 92a6c47c10fe8a27b77847e09809387a01993a6b10f3229797bce25bb7019a22.
 * Attribution/license: https://raw.githubusercontent.com/scipy/xsf/b3b55dbe6f06cb74891a39631945be870dbbdc21/LICENSE
 * This evaluation/control implementation is new TypeScript; no reference code copied.
 * Coefficients are descending; U/Q/S already contain their leading 1.
 */
const T = [9.60497373987051638749e0, 9.00260197203842689217e1, 2.23200534594684319226e3, 7.00332514112805075473e3, 5.55923013010394962768e4] as const;
const U = [1, 3.35617141647503099647e1, 5.21357949780152679795e2, 4.59432382970980127987e3, 2.26290000613890934246e4, 4.92673942608635921086e4] as const;
const P = [2.46196981473530512524e-10, 5.64189564831068821977e-1, 7.46321056442269912687e0, 4.86371970985681366614e1, 1.96520832956077098242e2, 5.26445194995477358631e2, 9.34528527171957607540e2, 1.02755188689515710272e3, 5.57535335369399327526e2] as const;
const Q = [1, 1.32281951154744992508e1, 8.67072140885989742329e1, 3.54937778887819891062e2, 9.75708501743205489753e2, 1.82390916687909736289e3, 2.24633760818710981792e3, 1.65666309194161350182e3, 5.57535340817727675546e2] as const;
const R = [5.64189583547755073984e-1, 1.27536670759978104416e0, 5.01905042251180477414e0, 6.16021097993053585195e0, 7.40974269950448939160e0, 2.97886665372100240670e0] as const;
const S = [1, 2.26052863220117276590e0, 9.39603524938001434673e0, 1.20489539808096656605e1, 1.70814450747565897222e1, 9.60896809063285878198e0, 3.36907645100081516050e0] as const;

function horner(value: number, coefficients: readonly number[]): number {
  let polynomial = coefficients[0]!;
  for (let index = 1; index < coefficients.length; index++) polynomial = polynomial * value + coefficients[index]!;
  return polynomial;
}
function invariantFailure(): never {
  throw { category: 'INTERNAL', reasonCode: 'NUMERICAL_INVARIANT_FAILED' } satisfies DomainFailure;
}

/** Internal standard normal CDF. Not reexported by the package entry point. */
export function normalCdf(x: number): number {
  if (Number.isNaN(x)) return invariantFailure();
  if (x === 0) return .5;
  if (x <= -40) return 0;
  if (x >= 40) return 1;
  const u = x / Math.SQRT2;
  const z = Math.abs(u);
  let value: number;
  if (z < 1) {
    const v = u * u;
    const erf = (u * horner(v, T)) / horner(v, U);
    value = .5 + .5 * erf;
  } else {
    const e = Math.exp(-(z * z));
    const numerator = horner(z, z < 8 ? P : R);
    const denominator = horner(z, z < 8 ? Q : S);
    const h = ((e * numerator) / denominator) / 2;
    value = x < 0 ? h : 1 - h;
  }
  if (!Number.isFinite(value)) throw unavailable('INVALID_DATA');
  if (value < 0) {
    if (value >= -2e-15) return 0;
    return invariantFailure();
  }
  if (value > 1) {
    if (value <= 1 + 2e-15) return 1;
    return invariantFailure();
  }
  return value;
}

/** log(polynomial(z)/z^degree): scaled Horner, using the existing coefficients. */
function scaledPolynomialLog(z: number, coefficients: readonly number[]): number {
  let scaled = coefficients[coefficients.length - 1]!;
  for (let index = coefficients.length - 2; index >= 0; index--) scaled = scaled / z + coefficients[index]!;
  return Math.log(scaled);
}

/** Internal log-CDF for weighted Greek tails. The pricing CDF above is unchanged. */
export function normalLogCdf(x: number): number {
  if (Number.isNaN(x)) return invariantFailure();
  if (x === Infinity) return 0;
  if (x === -Infinity) return -Infinity;
  const z = Math.abs(x / Math.SQRT2);
  if (z < 1) return Math.log(normalCdf(x));
  const exponent = -(z * z);
  // An extreme finite tail cannot be rescued by finite log-weights of valid inputs.
  if (exponent === -Infinity) return x < 0 ? -Infinity : 0;
  const numerator = z < 8 ? P : R;
  const denominator = z < 8 ? Q : S;
  const logRatio = scaledPolynomialLog(z, numerator) - scaledPolynomialLog(z, denominator)
    + (numerator.length - denominator.length) * Math.log(z);
  const logTail = exponent + logRatio - Math.LN2;
  const value = x < 0 ? logTail : Math.log1p(-Math.exp(logTail));
  if (Number.isNaN(value) || value > 0) return invariantFailure();
  return value;
}
