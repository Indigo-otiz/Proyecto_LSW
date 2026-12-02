/**
 * Datos de mercado del pasado y acceso «causal» a ellos: la pieza que impide mirar el futuro.
 *
 * Idea central del backtesting: al simular el día `D` solo se puede usar información conocida al cierre de `D`.
 * El servicio descarga de una vez todo el periodo (incluido lo que pasó después de `D`). Por eso el motor calcula
 * el valor y las decisiones de cada día con las consultas por índice de `Market` (`close`, `realizedVolAt`,
 * `optionCloseOn`, `hasRecentBar`), que reciben la sesión `i` (el día simulado) y solo devuelven datos de ese día
 * o anteriores.
 * Las comprobaciones de toda la ejecución (huecos, llegada al vencimiento, splits) y las velas de la gráfica sí
 * miran el periodo completo, pero no cambian ninguna decisión del día `D` (BKT-02).
 */
import { daysBetween } from './calendar.js';
import { realizedVolatility } from './volatility.js';

/** Vela diaria del subyacente (por ejemplo, AAPL); `date` es la fecha de la sesión en Nueva York. */
export interface UnderlyingBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Contrato listado; solo se conservan los campos que no describen el presente (BKT-02-B).
 * El listado de Alpaca trae también el interés abierto y el último precio publicado (con sus fechas), que describen
 * el presente: se descartan porque usarlos para una fecha pasada sería información del futuro.
 */
export interface OptionContractInfo {
  contractSymbol: string;
  optionType: 'CALL' | 'PUT';
  strike: number;
  expiration: string;
}

/** Precio de cierre de un contrato de opciones en una sesión (vela diaria del contrato). */
export interface OptionBar {
  date: string;
  close: number;
}

/** Datos ya descargados por el servicio: el motor solo los lee a través de vistas recortadas a `D`. */
export interface HistoricalDataset {
  symbol: string;
  /** Velas diarias del subyacente, incluido el calentamiento previo a la entrada. */
  underlying: readonly UnderlyingBar[];
  /** Contratos candidatos (activos y ya vencidos) que el servicio descargó para el periodo. */
  contracts: readonly OptionContractInfo[];
  /** Velas de cada contrato, indexadas por su símbolo OCC (por ejemplo, `AAPL250417P00215000`). */
  optionBars: Readonly<Record<string, readonly OptionBar[]>>;
  /** Origen de las velas y del proveedor; se informan en el resultado, no afectan al cálculo. */
  candlesSource?: 'ALPACA' | 'CACHE' | 'FIXTURE';
  provider?: string | null;
  stockFeed?: string | null;
}

/**
 * Sesiones de existencia de un contrato (D2): vela en alguna de las 10 sesiones hasta `D`.
 * Alpaca no publica la fecha de listado de cada contrato, así que se considera que «existía» el día `D` si cotizó
 * en las últimas 10 sesiones. Es una regla que solo mira hacia atrás.
 */
export const EXISTENCE_SESSIONS = 10;
/** Hueco máximo admitido entre velas del subyacente (BKT-15). */
export const MAX_GAP_DAYS = 5;

/**
 * Acceso causal al dataset. Cada consulta recibe el índice de la sesión `D` y no devuelve nada posterior.
 */
export class Market {
  /** Fechas de sesión en orden cronológico; la posición en este arreglo es el índice `i` que usan todos los métodos. */
  readonly sessions: readonly string[];
  /** Cierres del subyacente, alineados con `sessions`. */
  readonly closes: readonly number[];
  /** Fecha → índice, para encontrar una sesión sin recorrer el arreglo. */
  private readonly index = new Map<string, number>();
  /** Símbolo del contrato → (fecha → cierre). */
  private readonly optionCloses = new Map<string, Map<string, number>>();
  /** Símbolo del contrato → fechas con vela, ordenadas (para `hasRecentBar`). */
  private readonly optionDates = new Map<string, string[]>();
  readonly contracts: readonly OptionContractInfo[];

  constructor(readonly dataset: HistoricalDataset) {
    // Ordena las velas por fecha: el resto del motor asume que el índice crece con el tiempo.
    const bars = [...dataset.underlying].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    this.sessions = bars.map((bar) => bar.date);
    this.closes = bars.map((bar) => bar.close);
    this.sessions.forEach((date, i) => this.index.set(date, i));
    this.contracts = dataset.contracts;
    for (const [symbol, list] of Object.entries(dataset.optionBars)) {
      const byDate = new Map<string, number>();
      // Descarta cierres negativos o no numéricos (datos corruptos del proveedor).
      for (const bar of list) if (bar.close >= 0 && Number.isFinite(bar.close)) byDate.set(bar.date, bar.close);
      this.optionCloses.set(symbol, byDate);
      this.optionDates.set(symbol, [...byDate.keys()].sort());
    }
  }

  /** Índice de la sesión con esa fecha exacta, o `undefined` si ese día no hubo mercado. */
  indexOf(date: string): number | undefined {
    return this.index.get(date);
  }

  /** Primera sesión con fecha `>= date`. Ejemplo: una entrada en sábado se mueve al lunes siguiente. */
  sessionOnOrAfter(date: string): number | undefined {
    const i = this.sessions.findIndex((d) => d >= date);
    return i < 0 ? undefined : i;
  }

  /** Última sesión con fecha `<= date`. Ejemplo: un vencimiento en Viernes Santo se liquida con el cierre del jueves. */
  sessionOnOrBefore(date: string): number | undefined {
    for (let i = this.sessions.length - 1; i >= 0; i--) if (this.sessions[i]! <= date) return i;
    return undefined;
  }

  /** Cierre del subyacente en la sesión `i`. */
  close(i: number): number {
    return this.closes[i]!;
  }

  /**
   * Volatilidad realizada con cierres hasta la sesión `i` incluida.
   * `slice(0, i + 1)` es lo que garantiza que no entren cierres posteriores al día simulado.
   */
  realizedVolAt(i: number, sessions: number): number | null {
    return realizedVolatility(this.closes.slice(0, i + 1), sessions);
  }

  /** Cierre real del contrato en la sesión `i`, si existe. */
  optionCloseOn(contractSymbol: string, i: number): number | undefined {
    return this.optionCloses.get(contractSymbol)?.get(this.sessions[i]!);
  }

  /**
   * ¿Tiene el contrato vela en alguna de las 10 sesiones hasta `i`? Es la regla de existencia de D2:
   * la ventana va de `i − 9` a `i`, nunca hacia adelante.
   */
  hasRecentBar(contractSymbol: string, i: number): boolean {
    const dates = this.optionDates.get(contractSymbol);
    if (!dates || dates.length === 0) return false;
    const from = this.sessions[Math.max(0, i - EXISTENCE_SESSIONS + 1)]!;
    const to = this.sessions[i]!;
    return dates.some((d) => d >= from && d <= to);
  }

  /**
   * Primer hueco de más de `MAX_GAP_DAYS` días naturales entre las sesiones `[from, to]`.
   * Un fin de semana largo son 3–4 días; un hueco mayor indica datos faltantes y la simulación no sería fiable.
   */
  findGap(from: number, to: number): { after: string; before: string } | null {
    for (let i = Math.max(1, from + 1); i <= to; i++) {
      if (daysBetween(this.sessions[i - 1]!, this.sessions[i]!) > MAX_GAP_DAYS) return { after: this.sessions[i - 1]!, before: this.sessions[i]! };
    }
    return null;
  }
}

/** Tipo de opción que se vende en cada estrategia: Covered Call vende CALL; Cash-Secured Put vende PUT. */
export function optionTypeFor(strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL'): 'CALL' | 'PUT' {
  return strategy === 'COVERED_CALL' ? 'CALL' : 'PUT';
}

/**
 * Strike estrictamente fuera de dinero (OTM) respecto al cierre: CALL por encima del precio, PUT por debajo.
 * Las dos estrategias venden opciones OTM para cobrar prima sin ser asignadas de inmediato.
 */
export function isOtm(optionType: 'CALL' | 'PUT', strike: number, close: number): boolean {
  return optionType === 'CALL' ? strike > close : strike < close;
}

/**
 * Strike dentro de la banda `±band` del cierre de `D` (por ejemplo, ±30 %). El `1e-12` absorbe errores de redondeo
 * de coma flotante en el borde exacto de la banda.
 */
export function inBand(strike: number, close: number, band: number): boolean {
  return Math.abs(strike / close - 1) <= band + 1e-12;
}

/**
 * Paso de la malla sintética según el cierre de `D`, con tramos semiabiertos (BKT-28).
 * El universo sintético se usa con la política `ESTIMATED_ONLY` y, con `REAL_OR_ESTIMATED`, en los días sin
 * historia de opciones (en Alpaca, antes del 2024-01-18). Sus strikes siguen la separación típica del mercado:
 * 0.5 por debajo de 25 USD, 1 hasta 100, 2.5 hasta 250 y 5 por encima.
 */
export function gridStep(close: number): number {
  if (close < 25) return 0.5;
  if (close < 100) return 1;
  if (close < 250) return 2.5;
  return 5;
}

/**
 * Strikes sintéticos OTM dentro de la banda de `D`: múltiplos del paso entre `close × (1 − band)` y `close × (1 + band)`.
 * Los `1e-9` evitan perder el extremo por redondeo; `toFixed(4)` limpia decimales como 212.50000001.
 */
export function syntheticStrikes(optionType: 'CALL' | 'PUT', close: number, band: number): number[] {
  const step = gridStep(close);
  const low = Math.ceil((close * (1 - band)) / step - 1e-9) * step;
  const high = Math.floor((close * (1 + band)) / step + 1e-9) * step;
  const out: number[] = [];
  for (let k = Math.round(low / step); k * step <= high + 1e-9; k++) {
    const strike = Number((k * step).toFixed(4));
    if (strike > 0 && isOtm(optionType, strike, close) && inBand(strike, close, band)) out.push(strike);
  }
  return out;
}

/** ¿El strike pedido es un punto válido de la malla sintética de ese día? (múltiplo exacto del paso y dentro de la banda). */
export function onSyntheticGrid(strike: number, close: number, band: number): boolean {
  const step = gridStep(close);
  const k = strike / step;
  return Math.abs(k - Math.round(k)) < 1e-9 && inBand(strike, close, band);
}
