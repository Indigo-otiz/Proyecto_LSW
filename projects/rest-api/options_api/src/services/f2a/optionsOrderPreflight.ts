import type { BrokerCredentials, BrokerOrderIntent, SupportedBroker } from '@sixseven/contracts';
import { AlpacaPaperBrokerAdapter } from '../../adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { computeAlpacaCapacity, type AlpacaReads } from '../brokers/alpacaCapacity.js';
import { parseOcc } from './optionOrderRules.js';

/**
 * v2-ordenes-paper-desde-modos · D1 · preflight de SOLO LECTURA de una orden CC/CSP de apertura.
 * - [BRK-07] capacidad leída del broker en el momento de la solicitud con la lógica de `[AAE-02/03/04]`;
 * - [BRK-08] nivel de opciones con fallo cerrado según una tabla declarada por broker y estrategia;
 * - [BRK-10] contrato existente, activo y negociable según el broker;
 * - [BRK-11] lista de brokers habilitados para transmitir opciones, VACÍA en producción.
 * No escribe en el broker, no transmite y no toca P-1 (`transmissionGate.ts`, `envLoader.ts`).
 */

/** [BRK-11] Brokers habilitados para TRANSMITIR CC/CSP. Vacía hasta la evidencia PAPER real autorizada (D2 L2–L5). */
export const OPTIONS_ENABLED_BROKERS: ReadonlySet<SupportedBroker> = immutableEmptySet();

/** `Object.freeze` no impide `add` en un Set: estos métodos lanzan para que la lista no pueda ampliarse en ejecución. */
function immutableEmptySet(): ReadonlySet<SupportedBroker> {
  const set = new Set<SupportedBroker>();
  for (const method of ['add', 'delete', 'clear'] as const) {
    Object.defineProperty(set, method, { value: () => { throw new Error('OPTIONS_ENABLED_BROKERS es inmutable (BRK-11)'); } });
  }
  return Object.freeze(set);
}

/**
 * [BRK-08] Nivel mínimo de opciones por broker y estrategia, de documentación oficial verificada. Sin entrada ⇒ rechazo.
 * Alpaca: «Level 1: Sell a covered call, Sell cash-secured put»; el nivel efectivo es `options_trading_level`
 * (≤ `options_approved_level`). Fuentes: https://docs.alpaca.markets/docs/options-trading y
 * https://docs.alpaca.markets/docs/options-trading-overview (actualizadas el 2026-11-24, consultadas el 2026-11-25).
 * Webull e IBKR: sin entrada (fuera de la primera habilitación).
 */
export const OPTIONS_MIN_LEVEL: Readonly<Partial<Record<SupportedBroker, Readonly<Partial<Record<'COVERED_CALL' | 'CASH_SECURED_PUT', number>>>>>> =
  Object.freeze({ ALPACA: Object.freeze({ COVERED_CALL: 1, CASH_SECURED_PUT: 1 }) });

export type OptionsPreflightCode =
  | 'CAPACITY_NOT_VERIFIABLE'
  | 'INSUFFICIENT_VERIFIED_CASH'
  | 'SHARES_NOT_VERIFIED'
  | 'INSUFFICIENT_VERIFIED_SHARES'
  | 'OPTIONS_LEVEL_NOT_VERIFIED'
  | 'CONTRACT_NOT_TRADABLE';

export interface PreflightCheck { id: 'BROKER_READER' | 'OPTIONS_LEVEL' | 'CAPACITY' | 'CONTRACT'; ok: boolean; detail: string }

export interface OptionsPreflightOutcome {
  passed: boolean;
  code?: OptionsPreflightCode | undefined;
  message: string;
  checks: PreflightCheck[];
  /** Reloj de mercado informado por el broker (solo informativo: no condiciona el resultado del preflight). */
  market?: { isOpen: boolean; nextOpen: string | null; nextClose: string | null; observedAt: string; source: 'ALPACA_PAPER_CLOCK' } | undefined;
  /** Capacidad verificada con fuente y fecha (`[ORD-UI-02]`). */
  capacity?: {
    kind: 'CASH' | 'SHARES';
    required: number;
    verified: number | null;
    unit: 'USD_CENTS' | 'SHARES';
    source: string;
    observedAt: string;
  } | undefined;
  optionsLevel?: { required: number | null; reported: number | null; field: 'options_trading_level' } | undefined;
  observedAt: string;
}

/** Lecturas de un broker con lectura normalizada. Solo GET; ninguna escritura. */
export interface OptionsPreflightReader {
  /** `NOT_EXPOSED_BY_API`: la API del broker no informa el nivel de opciones (IBKR/Webull); el nivel no se puede exigir ni inventar. */
  optionsLevelSource?: 'REPORTED' | 'NOT_EXPOSED_BY_API';
  /** `DEFERRED_TO_ADAPTER_PREVIEW`: el contrato lo valida el adaptador del broker (previsualización oficial) antes de enviar. */
  contractCheck?: 'READER' | 'DEFERRED_TO_ADAPTER_PREVIEW';
  readAccountSnapshot(credentials: BrokerCredentials): Promise<{ ok: true; reads: AlpacaReads; observedAt: string } | { ok: false }>;
  readContract(credentials: BrokerCredentials, occSymbol: string): Promise<{ ok: true; contract: any } | { ok: false; notFound?: boolean }>;
  /** Reloj de mercado del broker (GET, informativo). Opcional: sin él el preflight no informa el horario. */
  readClock?(credentials: BrokerCredentials): Promise<{ ok: true; clock: { is_open?: unknown; next_open?: unknown; next_close?: unknown; timestamp?: unknown } } | { ok: false }>;
}

/** Lector Alpaca PAPER: reutiliza el adaptador y su lista de recursos de solo lectura del host PAPER. */
export function createAlpacaPreflightReader(fetchFn: typeof fetch = fetch, now: () => string = () => new Date().toISOString()): OptionsPreflightReader {
  const adapter = new AlpacaPaperBrokerAdapter({ fetchFn });
  return {
    async readAccountSnapshot(credentials) {
      try {
        const get = async (path: 'account' | 'positions' | 'orders?status=open&limit=500&nested=true') => {
          const r = await adapter.readAnalysisResource({ ...credentials, paper: true }, path);
          if (!r.ok) throw new Error('BROKER_READ_UNAVAILABLE');
          return r.json() as Promise<any>;
        };
        const [account, positions, orders] = await Promise.all([get('account'), get('positions'), get('orders?status=open&limit=500&nested=true')]);
        if (!account || !Array.isArray(positions) || !Array.isArray(orders)) return { ok: false };
        return { ok: true, reads: { account, positions, orders }, observedAt: now() };
      } catch { return { ok: false }; }
    },
    async readClock(credentials) {
      try {
        const r = await adapter.readAnalysisResource({ ...credentials, paper: true }, 'clock');
        if (!r.ok) return { ok: false };
        const clock = await r.json() as any;
        return clock && typeof clock === 'object' ? { ok: true, clock } : { ok: false };
      } catch { return { ok: false }; }
    },
    async readContract(credentials, occSymbol) {
      try {
        const r = await adapter.readOptionContract({ ...credentials, paper: true }, occSymbol);
        if (r.status === 404) return { ok: false, notFound: true };
        if (!r.ok) return { ok: false };
        return { ok: true, contract: await r.json() };
      } catch { return { ok: false }; }
    },
  };
}

const fail = (code: OptionsPreflightCode, message: string, checks: PreflightCheck[], observedAt: string, extra: Partial<OptionsPreflightOutcome> = {}): OptionsPreflightOutcome =>
  ({ passed: false, code, message, checks, observedAt, ...extra });

export class OptionsOrderPreflight {
  constructor(
    private readonly readers: Partial<Record<SupportedBroker, OptionsPreflightReader>>,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly minLevels: typeof OPTIONS_MIN_LEVEL = OPTIONS_MIN_LEVEL,
  ) {}

  /** Una CC o CSP de apertura pasa por este preflight; el resto de órdenes no. */
  static applies(intent: Pick<BrokerOrderIntent, 'strategyType' | 'orderAction'>): boolean {
    return (intent.strategyType === 'COVERED_CALL' || intent.strategyType === 'CASH_SECURED_PUT') && intent.orderAction === 'SELL_TO_OPEN';
  }

  /**
   * @param expectedAccountNumber número de la cuenta vinculada de la intención: la lectura del broker debe ser de ESA cuenta
   * ([BRK-09], igual que el lector de análisis). Sin él, o si no coincide, la capacidad no es verificable.
   */
  async check(intent: BrokerOrderIntent, credentials: BrokerCredentials, expectedAccountNumber?: string): Promise<OptionsPreflightOutcome> {
    const at = this.now();
    const checks: PreflightCheck[] = [];
    const strategy = intent.strategyType as 'COVERED_CALL' | 'CASH_SECURED_PUT';
    const reader = this.readers[intent.broker];
    if (!reader) {
      checks.push({ id: 'BROKER_READER', ok: false, detail: `${intent.broker} no tiene lectura normalizada de cartera.` });
      return fail('CAPACITY_NOT_VERIFIABLE', `No se puede verificar la capacidad en ${intent.broker}: no hay lectura normalizada de su cartera.`, checks, at);
    }
    const snapshot = await reader.readAccountSnapshot(credentials);
    if (!snapshot.ok) {
      checks.push({ id: 'BROKER_READER', ok: false, detail: 'El broker no devolvió cuenta, posiciones u órdenes abiertas.' });
      return fail('CAPACITY_NOT_VERIFIABLE', 'No se pudo leer la cuenta del broker en este momento.', checks, at);
    }
    const brokerAccount = String(snapshot.reads.account?.account_number ?? '');
    if (!expectedAccountNumber || brokerAccount !== expectedAccountNumber || snapshot.reads.account?.currency !== 'USD') {
      checks.push({ id: 'BROKER_READER', ok: false, detail: 'La cuenta leída del broker no coincide con la cuenta vinculada (número o divisa).' });
      return fail('CAPACITY_NOT_VERIFIABLE', 'No se pudo verificar con el broker que las credenciales correspondan a la cuenta vinculada.', checks, at);
    }
    checks.push({ id: 'BROKER_READER', ok: true, detail: `Cuenta …${brokerAccount.slice(-4)} verificada con el broker (${snapshot.observedAt}).` });

    // [BRK-08] Nivel de opciones: campo efectivo, informado y ≥ mínimo declarado; sin mínimo declarado ⇒ rechazo.
    const required = this.minLevels[intent.broker]?.[strategy] ?? null;
    const raw = snapshot.reads.account?.options_trading_level;
    const reported = raw === undefined || raw === null || String(raw).trim() === '' || !Number.isSafeInteger(Number(raw)) ? null : Number(raw);
    const optionsLevel = { required, reported, field: 'options_trading_level' as const };
    const levelNotExposed = reader.optionsLevelSource === 'NOT_EXPOSED_BY_API';
    if (levelNotExposed) {
      checks.push({ id: 'OPTIONS_LEVEL', ok: true, detail: `${intent.broker} no expone el nivel de opciones por API: NO verificado. El broker rechazará la orden si la cuenta no tiene permiso para ${strategy}.` });
    } else if (required === null || reported === null || reported < required) {
      checks.push({ id: 'OPTIONS_LEVEL', ok: false, detail: required === null ? `Sin nivel mínimo declarado para ${strategy} en ${intent.broker}.`
        : reported === null ? 'El broker no informa el nivel de opciones.' : `Nivel ${reported} < mínimo ${required}.` });
      return fail('OPTIONS_LEVEL_NOT_VERIFIED', 'El nivel de opciones de la cuenta no está verificado para esta estrategia.', checks, at, { optionsLevel });
    }
    if (!levelNotExposed) checks.push({ id: 'OPTIONS_LEVEL', ok: true, detail: `Nivel ${reported} ≥ ${required} (options_trading_level).` });

    // [BRK-07] Capacidad con la lógica de [AAE-02/03/04]; nunca acciones totales; obligaciones desconocidas ⇒ no verificable.
    // Las órdenes abiertas que el broker informa (vender-para-abrir simples) reservan colateral en lugar de invalidar la capacidad; cualquier otra sigue bloqueando.
    const cap = computeAlpacaCapacity(snapshot.reads, intent.symbol, { normalizeOpenOptionOrders: true });
    if (!cap.obligationsKnown) {
      checks.push({ id: 'CAPACITY', ok: false, detail: `Obligaciones no verificables: ${cap.limitations.join(', ')}.` });
      return fail('CAPACITY_NOT_VERIFIABLE', 'La cuenta tiene órdenes abiertas u obligaciones no normalizadas: la capacidad no es verificable.', checks, at, { optionsLevel });
    }
    let capacity: OptionsPreflightOutcome['capacity'];
    if (strategy === 'CASH_SECURED_PUT') {
      const need = intent.requiredCollateralCents > 0 ? intent.requiredCollateralCents : intent.strikeCents * 100 * intent.contractsCount;
      capacity = { kind: 'CASH', required: need, verified: cap.cashCents, unit: 'USD_CENTS', source: intent.broker === 'ALPACA' ? 'MIN_ALPACA_PAPER_CASH_AND_OPTIONS_BUYING_POWER' : `${intent.broker}_CASH_BALANCE`, observedAt: snapshot.observedAt };
      if (cap.cashCents === null) {
        checks.push({ id: 'CAPACITY', ok: false, detail: 'El broker no informa efectivo o poder de compra de opciones.' });
        return fail('CAPACITY_NOT_VERIFIABLE', 'El efectivo o el poder de compra de opciones no están verificados.', checks, at, { optionsLevel, capacity });
      }
      if (cap.cashCents < need) {
        checks.push({ id: 'CAPACITY', ok: false, detail: `Efectivo verificado ${cap.cashCents} < requerido ${need} (centavos).` });
        return fail('INSUFFICIENT_VERIFIED_CASH', 'El efectivo verificado no cubre el colateral de la CSP.', checks, at, { optionsLevel, capacity });
      }
    } else {
      const need = intent.contractsCount * 100;
      capacity = { kind: 'SHARES', required: need, verified: cap.freeShares, unit: 'SHARES', source: intent.broker === 'ALPACA' ? 'ALPACA_PAPER_QTY_AVAILABLE' : `${intent.broker}_POSITION_QUANTITY`, observedAt: snapshot.observedAt };
      if (cap.freeShares === null) {
        checks.push({ id: 'CAPACITY', ok: false, detail: 'El broker no informa la cantidad disponible de acciones.' });
        return fail('SHARES_NOT_VERIFIED', 'Las acciones libres no están verificadas; no se usan las acciones totales.', checks, at, { optionsLevel, capacity });
      }
      if (cap.freeShares < need) {
        checks.push({ id: 'CAPACITY', ok: false, detail: `Acciones libres ${cap.freeShares} < requeridas ${need}.` });
        return fail('INSUFFICIENT_VERIFIED_SHARES', 'Las acciones libres verificadas no cubren el Covered Call.', checks, at, { optionsLevel, capacity });
      }
    }
    checks.push({ id: 'CAPACITY', ok: true, detail: 'Capacidad verificada con el broker.' });

    // [BRK-10] Contrato existente, activo, negociable y coherente con la intención.
    if (reader.contractCheck === 'DEFERRED_TO_ADAPTER_PREVIEW') {
      if (!parseOcc(intent.optionSymbol)) {
        checks.push({ id: 'CONTRACT', ok: false, detail: 'El símbolo OCC de la orden no es válido.' });
        return fail('CONTRACT_NOT_TRADABLE', `El contrato ${intent.optionSymbol} no es operable según el broker.`, checks, at, { optionsLevel, capacity });
      }
      checks.push({ id: 'CONTRACT', ok: true, detail: `${intent.broker} valida el contrato con su previsualización oficial al enviar (fallo cerrado).` });
      return { passed: true, message: 'Preflight superado (solo lectura). La transmisión sigue sujeta a P-1 y a la habilitación de D2.', checks, capacity, optionsLevel, observedAt: at };
    }
    const occ = parseOcc(intent.optionSymbol);
    const contract = occ ? await reader.readContract(credentials, intent.optionSymbol) : { ok: false as const };
    const c = contract.ok ? contract.contract : null;
    const coherent = Boolean(c && occ && String(c.symbol) === intent.optionSymbol && String(c.status) === 'active' && c.tradable === true
      && String(c.type).toUpperCase() === occ.type && String(c.expiration_date) === occ.expiration
      && Math.round(Number(c.strike_price) * 100) === occ.strikeCents && String(c.underlying_symbol ?? c.root_symbol ?? '').toUpperCase() === intent.symbol);
    if (!coherent) {
      checks.push({ id: 'CONTRACT', ok: false, detail: !contract.ok ? 'El broker no encontró el contrato o no respondió.' : 'El contrato no está activo, no es negociable o no coincide con la orden.' });
      return fail('CONTRACT_NOT_TRADABLE', `El contrato ${intent.optionSymbol} no es operable según el broker.`, checks, at, { optionsLevel, capacity });
    }
    checks.push({ id: 'CONTRACT', ok: true, detail: `Contrato ${intent.optionSymbol} activo y negociable.` });
    // Horario informado por el broker (informativo): un fallo del reloj nunca aprueba ni rechaza la orden.
    const clock = reader.readClock ? await reader.readClock(credentials) : null;
    const market = clock && clock.ok && typeof clock.clock.is_open === 'boolean'
      ? { isOpen: clock.clock.is_open, nextOpen: typeof clock.clock.next_open === 'string' ? clock.clock.next_open : null,
        nextClose: typeof clock.clock.next_close === 'string' ? clock.clock.next_close : null,
        observedAt: typeof clock.clock.timestamp === 'string' ? clock.clock.timestamp : at, source: 'ALPACA_PAPER_CLOCK' as const }
      : undefined;
    return { passed: true, message: 'Preflight superado (solo lectura). La transmisión sigue sujeta a P-1 y a la habilitación de D2.', checks, capacity, optionsLevel, ...(market ? { market } : {}), observedAt: at };
  }
}
