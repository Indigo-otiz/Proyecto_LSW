import { SECONDS_PER_ACT365_YEAR, type ImpliedVolatilityRequest, type ValuationInput } from '@sixseven/contracts/quant';
import { generalCallPrice, generalPutPrice, standardTerms, zeroVolatilityPrice } from '../pricing/blackScholes.js';
import { normalCdf } from '../math/normalCdf.js';
import { calculateEuropeanImpliedVolatility } from '../iv/calculateEuropeanImpliedVolatility.js';
import { deterministicUuid } from './identity.js';
import { sessionAsOf } from './calendar.js';

/**
 * Adaptador del pricing europeo existente para la simulación histórica (D5).
 * Las opciones listadas son americanas; se aproximan como europeas y la limitación se declara.
 *
 * Se usa en dos casos:
 *  - Sin precio real de la opción: se estima la prima con Black-Scholes y la volatilidad realizada del subyacente.
 *  - Con precio real: se despeja la volatilidad implícita y con ella se calcula la delta (para elegir contratos) y
 *    se valoran los días en que el contrato no cotizó.
 * No reimplementa fórmulas: reutiliza las funciones puras de `pricing/`, `math/` e `iv/` de quant-core.
 */

/** Datos de una opción en un día concreto: todo lo que necesita el modelo para valorarla. */
export interface OptionPoint {
  symbol: string;
  optionType: 'CALL' | 'PUT';
  strike: number;
  expiration: string;
  /** Sesión de valoración `D` (`YYYY-MM-DD`). */
  date: string;
  /** Cierre del subyacente en `date`. */
  spot: number;
  /** Tasa libre de riesgo anual (por ejemplo, 0.04 = 4 %). */
  riskFreeRate: number;
}

/**
 * Convierte un `OptionPoint` al formato de valoración del pricing de quant-core. Los identificadores son
 * deterministas (mismo contrato y día → mismo id) y el vencimiento se fija a las 16:00 de Nueva York.
 * Dividendo cero: el modelo no tiene datos de dividendos históricos.
 */
function valuation(point: OptionPoint) {
  const key = `${point.symbol}|${point.optionType}|${point.strike}|${point.expiration}`;
  return {
    inputId: deterministicUuid(`${key}|${point.date}`),
    contract: {
      contractId: deterministicUuid(key),
      underlyingSymbol: point.symbol,
      optionType: point.optionType,
      exerciseStyle: 'EUROPEAN' as const,
      strike: point.strike,
      expirationAt: sessionAsOf(point.expiration),
      multiplier: 100,
      currency: 'USD' as const,
    },
    spot: point.spot,
    valuationAt: sessionAsOf(point.date),
    riskFreeRateAnnual: point.riskFreeRate,
    dividendYieldAnnual: 0,
  };
}

/**
 * Valor intrínseco por acción: lo que vale la opción si se ejerciera ahora.
 * CALL: `max(0, precio − strike)`; PUT: `max(0, strike − precio)`. Al vencimiento la opción vale exactamente esto.
 */
export function intrinsicValue(optionType: 'CALL' | 'PUT', spot: number, strike: number): number {
  return Math.max(0, optionType === 'CALL' ? spot - strike : strike - spot);
}

/**
 * Entrada de valoración ya normalizada para las fórmulas puras del pricing existente.
 * Los datos los construye el propio motor (no hay entrada externa que validar), así que se evita
 * la validación Zod por llamada, que haría inviable el recorrido diario del modo automático.
 */
function rawValuation(point: OptionPoint, volatility: number): ValuationInput {
  const base = valuation(point);
  // Tiempo al vencimiento en años (convención ACT/365): de las 16:00 de `D` a las 16:00 del vencimiento.
  const timeToExpiryYears = (Date.parse(base.contract.expirationAt) - Date.parse(base.valuationAt)) / 1000 / SECONDS_PER_ACT365_YEAR;
  return { ...base, volatilityAnnual: volatility, timeToExpiryYears } as ValuationInput;
}

/**
 * Precio Black-Scholes por acción, o `null` si el modelo no puede valorarlo.
 * Es la prima «estimada» que se usa cuando no hay precio real del contrato ese día.
 */
export function estimatePremium(point: OptionPoint, volatility: number): number | null {
  // El día del vencimiento (o después) ya no hay valor temporal: solo queda el intrínseco.
  if (point.date >= point.expiration) return intrinsicValue(point.optionType, point.spot, point.strike);
  // `!(x >= 0)` también rechaza NaN, que no cumple ninguna comparación.
  if (!(volatility >= 0) || !Number.isFinite(volatility) || !(point.spot > 0)) return null;
  try {
    const v = rawValuation(point, volatility);
    // Con volatilidad cero el modelo degenera; el pricing tiene una fórmula específica para ese caso.
    const price = volatility === 0 ? zeroVolatilityPrice(v) : point.optionType === 'CALL' ? generalCallPrice(v) : generalPutPrice(v);
    return Number.isFinite(price) && price >= 0 ? price : null;
  } catch {
    return null;
  }
}

/**
 * Delta por acción con la volatilidad dada, o `null`. Con dividendo cero, `e^{-qT} = 1`:
 * CALL `N(d1)` y PUT `−N(−d1)`, con `d1` de las mismas fórmulas del pricing (`standardTerms`).
 * No se usa `regularGreeks` porque calcula todas las griegas (theta incluida) y es ~200 veces más lento.
 */
export function estimateDelta(point: OptionPoint, volatility: number): number | null {
  if (point.date >= point.expiration || !(volatility > 0) || !Number.isFinite(volatility)) return null;
  try {
    const { d1 } = standardTerms(rawValuation(point, volatility));
    const delta = point.optionType === 'CALL' ? normalCdf(d1) : -normalCdf(-d1);
    return Number.isFinite(delta) ? delta : null;
  } catch {
    return null;
  }
}

/**
 * Volatilidad implícita del precio observado, o `null` si no tiene solución (BKT-07).
 * Es la volatilidad que, metida en Black-Scholes, reproduce el precio real de mercado; se resuelve numéricamente.
 * Sirve para valorar los días sin vela y para calcular la delta de un contrato con precio real.
 */
export function impliedVolatility(point: OptionPoint, premium: number): number | null {
  if (point.date >= point.expiration || !(premium > 0)) return null;
  const request = {
    valuation: valuation(point),
    targetPremiumPerUnit: premium,
    targetPriceSource: 'LAST',
    // Tolerancias del solver numérico y máximo de iteraciones.
    solverOptions: { priceTolerance: 1e-8, volatilityTolerance: 1e-8, maxIterations: 200 },
    contractVersion: '1.0.0',
  } as unknown as ImpliedVolatilityRequest;
  const outcome = calculateEuropeanImpliedVolatility(request);
  // Un error del solver o un resultado «no disponible» (por ejemplo, un precio por debajo del mínimo de no arbitraje
  // del modelo) no tiene solución.
  if ('category' in outcome || outcome.result.availability !== 'AVAILABLE') return null;
  const volatility = outcome.result.value.volatilityAnnual;
  return volatility > 0 && Number.isFinite(volatility) ? volatility : null;
}
