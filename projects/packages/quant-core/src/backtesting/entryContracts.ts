import {
  BacktestContractsQuerySchema,
  BacktestContractsResponseSchema,
  type BacktestContractOption,
  type BacktestContractsResponse,
  type BacktestExpirationOption,
  type BacktestContractsQuery,
  type BacktestContractsQueryInput,
} from '@sixseven/contracts';
import { addDays, daysBetween, sessionAsOf, thirdFridaysBetween } from './calendar.js';
import { Market, optionTypeFor, syntheticStrikes, type HistoricalDataset } from './market.js';
import { estimateDelta, estimatePremium, impliedVolatility, type OptionPoint } from './pricing.js';
import { BASE_LIMITATIONS, ENTRY_HORIZON_DAYS, entryView, viewHasHistory } from './position.js';
import { checkUnderlyingCoverage } from './coverage.js';

/**
 * Delta objetivo del strike sugerido: |0.30| es un punto habitual en CSP y CC (regla práctica: aproximadamente un
 * 30 % de probabilidad de terminar dentro del dinero; la probabilidad neutral al riesgo exacta es N(d2), algo menor),
 * equilibrio entre prima cobrada y riesgo de asignación.
 */
const TARGET_ABS_DELTA = 0.3;

/** Elige por vencimiento el strike con |delta| más cercana a 0.30 (BKT-05); empate por strike más OTM. */
function suggest(optionType: 'CALL' | 'PUT', strikes: readonly BacktestContractOption[]): number | null {
  let best: BacktestContractOption | null = null;
  for (const option of strikes) {
    if (option.delta === null) continue; // sin delta no se puede comparar
    if (best === null || best.delta === null) { best = option; continue; }
    const distance = Math.abs(Math.abs(option.delta) - TARGET_ABS_DELTA);
    const bestDistance = Math.abs(Math.abs(best.delta) - TARGET_ABS_DELTA);
    // En empate se prefiere el strike más alejado del precio (menos riesgo de asignación).
    const moreOtm = optionType === 'CALL' ? option.strike > best.strike : option.strike < best.strike;
    if (distance < bestDistance - 1e-12 || (Math.abs(distance - bestDistance) <= 1e-12 && moreOtm)) best = option;
  }
  return best?.strike ?? null;
}

/**
 * Lista de contratos disponibles en la fecha de entrada (BKT-05, BKT-27, BKT-28, BKT-29).
 * Solo usa datos con cierre `<= asOf(entrada)`.
 *
 * Es lo que ve el usuario al pulsar «Buscar contratos de ese día»: vencimientos y strikes que existían ese día,
 * con su prima (real o estimada), su delta y un strike sugerido por vencimiento.
 * Hay dos caminos:
 *  - Con historia de opciones (en Alpaca, desde 2024-01-18): contratos reales que cotizaron en las 10 sesiones
 *    hasta la entrada incluida.
 *  - Universo sintético (política `ESTIMATED_ONLY`, o día sin historia con `REAL_OR_ESTIMATED`): terceros viernes
 *    y una malla de strikes, todo con prima estimada.
 */
export function listEntryContracts(input: BacktestContractsQueryInput | BacktestContractsQuery, dataset: HistoricalDataset): BacktestContractsResponse {
  const query = BacktestContractsQuerySchema.parse(input);
  const market = new Market(dataset);
  const provider = dataset.provider ?? null;
  // BKT-29: la cobertura del subyacente precede a las demás causas.
  const coverage = checkUnderlyingCoverage({ underlying: dataset.underlying, start: query.entryDate, warmupSessions: query.realizedVolSessions + 1, end: query.entryDate, strictEnd: true });
  if (coverage) return { status: 'UNAVAILABLE', reasonCode: coverage.reasonCode, message: coverage.message, details: coverage.details, provider };
  // Sesión de entrada: si la fecha pedida no tuvo mercado (fin de semana o festivo), la siguiente sesión.
  const i = market.sessionOnOrAfter(query.entryDate)!;
  const date = market.sessions[i]!;
  const close = market.close(i);
  const optionType = optionTypeFor(query.strategy);
  // Volatilidad con cierres hasta la entrada (no posteriores): base para estimar primas sin precio real.
  const realizedVol = market.realizedVolAt(i, query.realizedVolSessions);
  // Atajo para construir el punto de valoración de un strike y vencimiento en el día de entrada.
  const point = (strike: number, expiration: string): OptionPoint => ({ symbol: dataset.symbol, optionType, strike, expiration, date, spot: close, riskFreeRate: query.riskFreeRate });

  // Vista de candidatos: contratos OTM, en banda y con vencimiento dentro del horizonte (ver `entryView`).
  const view = query.premiumPolicy === 'ESTIMATED_ONLY' ? [] : entryView(market, optionType, i, query.strikeBand);
  const hasHistory = query.premiumPolicy !== 'ESTIMATED_ONLY' && viewHasHistory(market, view, i);
  if (query.premiumPolicy === 'REAL_ONLY' && !hasHistory) {
    return { status: 'UNAVAILABLE', reasonCode: 'NO_OPTION_HISTORY', message: 'La fecha de entrada no tiene historia de opciones y la política es REAL_ONLY.', details: { entrySession: date }, provider };
  }

  const limitations: string[] = [...BASE_LIMITATIONS];
  const expirations: BacktestExpirationOption[] = [];
  if (hasHistory) {
    // Camino con contratos reales, agrupados por vencimiento.
    const byExpiration = new Map<string, BacktestContractOption[]>();
    for (const contract of view) {
      if (!market.hasRecentBar(contract.contractSymbol, i)) continue; // no existía ese día (D2)
      const real = market.optionCloseOn(contract.contractSymbol, i);
      let premium: number | null = null;
      let source: BacktestContractOption['premiumSource'] = null;
      let delta: number | null = null;
      if (real !== undefined) {
        // Precio real: la delta se obtiene de su volatilidad implícita.
        premium = real;
        source = 'REAL';
        const iv = impliedVolatility(point(contract.strike, contract.expiration), real);
        delta = iv === null ? null : estimateDelta(point(contract.strike, contract.expiration), iv);
      } else if (query.premiumPolicy === 'REAL_OR_ESTIMATED' && realizedVol !== null) {
        // Existía pero no cotizó ese día: prima estimada con Black-Scholes y la volatilidad realizada.
        premium = estimatePremium(point(contract.strike, contract.expiration), realizedVol);
        source = premium === null ? null : 'ESTIMATED';
        delta = estimateDelta(point(contract.strike, contract.expiration), realizedVol);
      }
      const list = byExpiration.get(contract.expiration) ?? [];
      list.push({ strike: contract.strike, contractSymbol: contract.contractSymbol, syntheticContract: false, hasRealPrice: real !== undefined, premiumPerShare: premium, premiumSource: source, delta });
      byExpiration.set(contract.expiration, list);
    }
    // Vencimientos en orden cronológico y strikes de menor a mayor, cada vencimiento con su strike sugerido.
    for (const [expiration, strikes] of [...byExpiration.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      strikes.sort((a, b) => a.strike - b.strike);
      expirations.push({ expiration, dte: daysBetween(date, expiration), suggestedStrike: suggest(optionType, strikes), strikes });
    }
  } else {
    // Camino sin historia de opciones: contratos inventados con reglas del mercado, todos con prima estimada.
    limitations.push('Universo sintético: vencimientos en tercer viernes y strikes de una malla; todas las primas son estimadas.');
    for (const expiration of thirdFridaysBetween(date, addDays(date, ENTRY_HORIZON_DAYS))) {
      const strikes: BacktestContractOption[] = syntheticStrikes(optionType, close, query.strikeBand).map((strike) => {
        const premium = realizedVol === null ? null : estimatePremium(point(strike, expiration), realizedVol);
        const delta = realizedVol === null ? null : estimateDelta(point(strike, expiration), realizedVol);
        return { strike, contractSymbol: null, syntheticContract: true, hasRealPrice: false, premiumPerShare: premium, premiumSource: premium === null ? null : 'ESTIMATED', delta };
      });
      expirations.push({ expiration, dte: daysBetween(date, expiration), suggestedStrike: suggest(optionType, strikes), strikes });
    }
  }

  // Se valida la respuesta con el esquema compartido antes de devolverla al servicio.
  return BacktestContractsResponseSchema.parse({
    status: 'OK',
    symbol: dataset.symbol,
    strategy: query.strategy,
    entrySession: date,
    asOf: sessionAsOf(date),
    spot: close,
    hasOptionHistory: hasHistory,
    expirations,
    provider,
    limitations,
  });
}
