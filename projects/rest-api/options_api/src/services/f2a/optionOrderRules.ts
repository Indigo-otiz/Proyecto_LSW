import type { CreateOrderIntentInput } from '@sixseven/contracts';

/**
 * [BRK-05], [BRK-06] (v2-ordenes-paper-desde-modos, D1). Reglas puras de una intención de opción, comunes a los dos modos
 * de journal: sin I/O, sin reloj propio (la fecha de sesión la aporta quien llama) y sin tocar P-1 ni la transmisión.
 */
export type OptionIntentRuleCode = 'INVALID_OPTION_CONTRACT' | 'OPTION_CONTRACT_EXPIRED' | 'LIMIT_PRICE_REQUIRED';

export class OptionIntentRuleError extends Error {
  constructor(readonly code: OptionIntentRuleCode, message: string) {
    super(message);
    this.name = 'OptionIntentRuleError';
  }
}

export interface OccContract {
  root: string;
  expiration: string; // YYYY-MM-DD
  type: 'CALL' | 'PUT';
  strikeCents: number;
}

const OCC = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** Interpreta un símbolo OCC (raíz, AAMMDD, C/P y strike en milésimas de dólar). Devuelve null si no es válido. */
export function parseOcc(symbol: string): OccContract | null {
  const m = OCC.exec(symbol.trim().toUpperCase());
  if (!m) return null;
  const [, root, yy, mm, dd, cp, strikeMilli] = m;
  const year = 2000 + Number(yy);
  const month = Number(mm);
  const day = Number(dd);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const milli = Number(strikeMilli);
  // Un strike de opciones listadas es múltiplo de 0.01 USD: milésimas divisibles entre 10.
  if (!Number.isSafeInteger(milli) || milli <= 0 || milli % 10 !== 0) return null;
  return { root: root!, expiration: `${year}-${mm}-${dd}`, type: cp === 'C' ? 'CALL' : 'PUT', strikeCents: milli / 10 };
}

/** Fecha de la sesión vigente de Nueva York (YYYY-MM-DD) para un instante ISO. */
export function newYorkSessionDate(isoInstant: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(isoInstant));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Una intención de opción es CC o CSP; una venta a la apertura exige contrato y precio límite. */
export function isOptionIntent(input: Pick<CreateOrderIntentInput, 'strategyType'>): boolean {
  return input.strategyType === 'COVERED_CALL' || input.strategyType === 'CASH_SECURED_PUT';
}

/**
 * [BRK-05] Contrato OCC obligatorio y coherente con el subyacente, el tipo (put para CSP, call para CC) y el strike;
 * vencimiento no anterior a la sesión vigente. [BRK-06] Venta a la apertura de una opción: LIMIT con precio positivo.
 * Nunca convierte una intención de opción en una orden de acciones: sin contrato válido, rechaza.
 */
export function assertOptionIntentRules(input: CreateOrderIntentInput, nowIso: string): void {
  if (!isOptionIntent(input)) return;
  const occ = input.optionSymbol ? parseOcc(input.optionSymbol) : null;
  if (!occ) {
    throw new OptionIntentRuleError('INVALID_OPTION_CONTRACT', 'Una orden CC o CSP exige un contrato de opción OCC válido; no se convierte en una orden de acciones.');
  }
  const expectedType = input.strategyType === 'CASH_SECURED_PUT' ? 'PUT' : 'CALL';
  if (occ.root !== input.symbol.trim().toUpperCase()) {
    throw new OptionIntentRuleError('INVALID_OPTION_CONTRACT', `El contrato ${input.optionSymbol} no corresponde al subyacente ${input.symbol}.`);
  }
  if (occ.type !== expectedType) {
    throw new OptionIntentRuleError('INVALID_OPTION_CONTRACT', `El contrato ${input.optionSymbol} es un ${occ.type === 'CALL' ? 'call' : 'put'}; la estrategia exige un ${expectedType === 'CALL' ? 'call' : 'put'}.`);
  }
  if (occ.strikeCents !== input.strikeCents) {
    throw new OptionIntentRuleError('INVALID_OPTION_CONTRACT', `El strike indicado no coincide con el del contrato ${input.optionSymbol}.`);
  }
  if (occ.expiration < newYorkSessionDate(nowIso)) {
    throw new OptionIntentRuleError('OPTION_CONTRACT_EXPIRED', `El contrato ${input.optionSymbol} venció el ${occ.expiration}.`);
  }
  if (input.orderAction === 'SELL_TO_OPEN') {
    const limit = input.limitPriceCents;
    if (input.orderType !== 'LIMIT' || limit === null || limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) {
      throw new OptionIntentRuleError('LIMIT_PRICE_REQUIRED', 'Una venta a la apertura de una opción exige una orden LIMIT con precio límite positivo indicado por la persona.');
    }
  }
}
