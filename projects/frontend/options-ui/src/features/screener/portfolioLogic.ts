export type PortfolioOrigin = 'CONNECTED_ACCOUNT' | 'EDUCATIONAL_SIMULATION';

/** Procedencia del efectivo: nunca "verificado por el broker" (el backend no informa la procedencia). */
export type CashBasis = 'BROKER' | 'PLATFORM_LEDGER' | 'USER_INPUT';

export type PortfolioStatus = 'AVAILABLE' | 'PORTFOLIO_UNAVAILABLE';

export const SHARES_PER_CONTRACT = 100;

/** Estados de órdenes cuyas acciones/colateral siguen comprometidos (aproximación documentada). */
const OPEN_INTENT_STATUSES = new Set(['PENDING', 'SUBMITTED', 'ACCEPTED', 'FILLED', 'PARTIALLY_FILLED']);

export interface PortfolioSnapshot {
  status: PortfolioStatus;
  origin: PortfolioOrigin;
  /** `null` = el origen no lo informa (no se asume 100 acciones). */
  sharesOwned: number | null;
  committedShares: number | null;
  /** `null` = costo promedio desconocido (no se inventa). */
  averageCostBasis: number | null;
  freeCash: number | null;
  /** `null` si no hay efectivo. */
  cashBasis: CashBasis | null;
  reasons: string[];
}

export type CashResult =
  | { available: true; freeCashUSD: number; totalCashUSD?: number; reservedCollateralUSD?: number; cashSource?: 'BROKER' | 'PLATFORM_LEDGER' | 'DEFAULT' }
  | { available: false; reason: string };

export interface PositionLike {
  symbol: string;
  strategyType: string;
  status: string;
  contractsCount: number;
}

export type PositionsResult = { available: true; positions: readonly PositionLike[] } | { available: false; reason: string };

/** Acciones comprometidas por Covered Calls abiertas del símbolo (100 por contrato). */
export function committedSharesFor(positions: readonly PositionLike[], symbol: string): number {
  const sym = symbol.toUpperCase();
  return positions
    .filter((p) => p.symbol?.toUpperCase() === sym && p.strategyType === 'COVERED_CALL' && OPEN_INTENT_STATUSES.has(String(p.status).toUpperCase()))
    .reduce((acc, p) => acc + Math.max(0, Math.trunc(p.contractsCount || 0)) * SHARES_PER_CONTRACT, 0);
}

/**
 * Cartera de una cuenta conectada. El efectivo viene del endpoint de saldo; el backend actual NO expone
 * acciones ni costo promedio, por lo que quedan en `null` (nunca se asumen).
 */
export function buildConnectedSnapshot(
  accountId: string | null,
  cash: CashResult | null,
  positions: PositionsResult | null,
  symbol: string,
): PortfolioSnapshot {
  const reasons: string[] = [];
  if (!accountId) {
    return {
      status: 'PORTFOLIO_UNAVAILABLE', origin: 'CONNECTED_ACCOUNT', sharesOwned: null, committedShares: 0,
      averageCostBasis: null, freeCash: null, cashBasis: null,
      reasons: ['No hay una cuenta de broker conectada.'],
    };
  }
  if (!cash || !cash.available) {
    return {
      status: 'PORTFOLIO_UNAVAILABLE', origin: 'CONNECTED_ACCOUNT', sharesOwned: null, committedShares: 0,
      averageCostBasis: null, freeCash: null, cashBasis: null,
      reasons: [cash && !cash.available ? `Saldo no disponible: ${cash.reason}` : 'Saldo no consultado.'],
    };
  }
  const brokerCash = cash.cashSource === 'BROKER';
  // [EPC-UI-04] M3-04: con el saldo leído y las posiciones fallidas o sin consultar no se conoce lo comprometido; la
  // cartera es PORTFOLIO_UNAVAILABLE (datos parciales). El saldo se informa solo como dato parcial, sin habilitar nada.
  if (!positions || !positions.available) {
    const cashOrigin = brokerCash ? 'consultado al broker en una verificación de solo lectura' : 'del libro interno PAPER, no verificado con el broker';
    return {
      status: 'PORTFOLIO_UNAVAILABLE', origin: 'CONNECTED_ACCOUNT', sharesOwned: null, committedShares: null,
      averageCostBasis: null, freeCash: null, cashBasis: null,
      reasons: [
        `Posiciones no disponibles${positions && !positions.available ? `: ${positions.reason}` : ' (no consultadas)'}.`,
        `Datos parciales: se leyó un efectivo libre de $${cash.freeCashUSD.toFixed(2)} (${cashOrigin}), pero sin posiciones no se puede comprobar el colateral ni las acciones comprometidas; no se calcula ninguna recomendación.`,
      ],
    };
  }
  const committed = committedSharesFor(positions.positions, symbol);
  reasons.push(brokerCash ? 'El efectivo fue consultado al broker en una verificación de solo lectura.' : 'El efectivo proviene del libro interno PAPER de la plataforma (puede incluir saldos sintéticos o por defecto): NO está verificado con el broker.');
  reasons.push('El backend no expone tenencia de acciones ni costo promedio: la parte Covered Call requiere la simulación educativa.');
  return {
    status: 'AVAILABLE', origin: 'CONNECTED_ACCOUNT', sharesOwned: null, committedShares: committed,
    averageCostBasis: null, freeCash: cash.freeCashUSD, cashBasis: brokerCash ? 'BROKER' : 'PLATFORM_LEDGER', reasons,
  };
}

export interface EducationalInput {
  sharesOwned: number;
  committedShares: number;
  /** `null` = costo promedio vacío/desconocido (nunca se convierte en 0): el CSP no lo necesita, el CC sí. */
  averageCostBasis: number | null;
  freeCash: number;
}

/** Simulación educativa: datos escritos por el usuario, rotulados como tales. */
export function buildEducationalSnapshot(input: EducationalInput): PortfolioSnapshot {
  const finite = (n: number) => Number.isFinite(n) && n >= 0;
  const invalid = [
    !finite(input.sharesOwned) && 'Acciones en cartera',
    !finite(input.committedShares) && 'Acciones comprometidas',
    input.averageCostBasis !== null && !finite(input.averageCostBasis) && 'Costo promedio',
    !finite(input.freeCash) && 'Efectivo libre',
  ].filter((x): x is string => x !== false);
  const ok = invalid.length === 0;
  return {
    status: ok ? 'AVAILABLE' : 'PORTFOLIO_UNAVAILABLE',
    origin: 'EDUCATIONAL_SIMULATION',
    sharesOwned: ok ? Math.trunc(input.sharesOwned) : null,
    committedShares: ok ? Math.trunc(input.committedShares) : 0,
    averageCostBasis: ok ? input.averageCostBasis : null,
    freeCash: ok ? input.freeCash : null,
    cashBasis: ok ? 'USER_INPUT' : null,
    reasons: ok
      ? ['Simulación educativa: valores introducidos manualmente, no provienen de una cuenta conectada.']
      : [`Valores inválidos en la simulación: ${invalid.join(', ')}; deben ser números no negativos.`],
  };
}

export type StrategyFeasibility = 'FEASIBLE' | 'BLOCKED' | 'UNAVAILABLE';

export interface StrategyAssessment {
  state: StrategyFeasibility;
  contracts: number;
  reasons: string[];
}

export interface CspAssessment extends StrategyAssessment {
  requiredCollateralPerContractUSD: number | null;
  /** Dólares que faltan para un contrato (0 si alcanza). */
  deficitUSD: number | null;
}

export interface Recommendation {
  status: PortfolioStatus;
  availableShares: number | null;
  cc: StrategyAssessment;
  csp: CspAssessment;
  recommended: 'COVERED_CALL' | 'CASH_SECURED_PUT' | 'NONE';
  /** Base del efectivo de la estimación (`null` si no aplica). Nunca implica verificación del broker. */
  cashBasis: CashBasis | null;
  /** La previsualización de orden solo se habilita con una recomendación factible. */
  canPreviewOrder: boolean;
  previewContracts: number;
  headline: string;
}

export function evaluateRecommendation(
  snapshot: PortfolioSnapshot,
  strikes: { ccStrike?: number | null; cspStrike?: number | null },
): Recommendation {
  const unavailable: StrategyAssessment = { state: 'UNAVAILABLE', contracts: 0, reasons: snapshot.reasons };
  if (snapshot.status !== 'AVAILABLE') {
    return {
      status: 'PORTFOLIO_UNAVAILABLE',
      availableShares: null,
      cc: unavailable,
      csp: { ...unavailable, requiredCollateralPerContractUSD: null, deficitUSD: null },
      recommended: 'NONE',
      cashBasis: null,
      canPreviewOrder: false,
      previewContracts: 0,
      headline: 'PORTFOLIO_UNAVAILABLE: sin datos de cartera verificables no se simula ninguna recomendación.',
    };
  }

  // ---- Covered Call
  let availableShares: number | null = null;
  let cc: StrategyAssessment;
  if (snapshot.sharesOwned === null || snapshot.committedShares === null) {
    cc = { state: 'UNAVAILABLE', contracts: 0, reasons: ['No se conocen las acciones libres o sus restricciones; no se asumen 100.'] };
  } else {
    availableShares = Math.max(0, snapshot.sharesOwned - snapshot.committedShares);
    const contracts = Math.floor(availableShares / SHARES_PER_CONTRACT);
    const reasons: string[] = [];
    let state: StrategyFeasibility = 'FEASIBLE';
    if (contracts < 1) {
      state = 'BLOCKED';
      reasons.push(`Acciones libres: ${availableShares}. Se necesitan ${SHARES_PER_CONTRACT} por contrato (faltan ${SHARES_PER_CONTRACT - availableShares}).`);
    }
    const strike = strikes.ccStrike;
    if (state === 'FEASIBLE') {
      if (snapshot.averageCostBasis === null) {
        state = 'UNAVAILABLE';
        reasons.push('Costo promedio desconocido: no se puede verificar la protección de precio de compra.');
      } else if (!(typeof strike === 'number' && Number.isFinite(strike) && strike > 0)) {
        state = 'UNAVAILABLE';
        reasons.push('Indica el strike del Covered Call para verificar la protección de costo promedio.');
      } else if (strike < snapshot.averageCostBasis) {
        state = 'BLOCKED';
        reasons.push(`El strike $${strike.toFixed(2)} está por debajo del costo promedio $${snapshot.averageCostBasis.toFixed(2)}: se vendería con pérdida patrimonial.`);
      }
    }
    cc = { state, contracts: state === 'FEASIBLE' ? contracts : 0, reasons };
  }

  // ---- Cash-Secured Put
  const cspStrike = strikes.cspStrike;
  let csp: CspAssessment;
  if (snapshot.freeCash === null) {
    csp = { state: 'UNAVAILABLE', contracts: 0, reasons: ['Efectivo libre desconocido.'], requiredCollateralPerContractUSD: null, deficitUSD: null };
  } else if (!(typeof cspStrike === 'number' && Number.isFinite(cspStrike) && cspStrike > 0)) {
    csp = { state: 'UNAVAILABLE', contracts: 0, reasons: ['Indica el strike del Put para calcular el colateral.'], requiredCollateralPerContractUSD: null, deficitUSD: null };
  } else {
    const perContract = SHARES_PER_CONTRACT * cspStrike;
    const contracts = Math.floor(snapshot.freeCash / perContract);
    const deficit = Math.max(0, Math.round((perContract - snapshot.freeCash) * 100) / 100);
    csp = contracts >= 1
      ? { state: 'FEASIBLE', contracts, reasons: [], requiredCollateralPerContractUSD: perContract, deficitUSD: 0 }
      : {
        state: 'BLOCKED', contracts: 0, requiredCollateralPerContractUSD: perContract, deficitUSD: deficit,
        reasons: [`Colateral requerido por contrato: $${perContract.toFixed(2)}; efectivo libre: $${snapshot.freeCash.toFixed(2)}. Déficit: $${deficit.toFixed(2)}.`],
      };
  }

  // ---- Decisión (diseño): CC si hay ≥100 acciones libres y strike protegido; CSP si <100 y alcanza el efectivo.
  const enoughShares = availableShares !== null && availableShares >= SHARES_PER_CONTRACT;
  let recommended: Recommendation['recommended'] = 'NONE';
  if (cc.state === 'FEASIBLE') recommended = 'COVERED_CALL';
  else if (!enoughShares && csp.state === 'FEASIBLE') recommended = 'CASH_SECURED_PUT';

  const previewContracts = recommended === 'COVERED_CALL' ? cc.contracts : recommended === 'CASH_SECURED_PUT' ? csp.contracts : 0;
  const ledger = snapshot.cashBasis === 'PLATFORM_LEDGER';
  const ledgerTag = 'Estimación educativa (libro interno PAPER; efectivo NO verificado con el broker)';
  const headline = recommended === 'COVERED_CALL'
    ? `Covered Call viable: hasta ${cc.contracts} contrato(s).`
    : recommended === 'CASH_SECURED_PUT'
      ? (ledger
        ? `${ledgerTag}: el libro permitiría hasta ${csp.contracts} contrato(s) de Cash-Secured Put.`
        : `Cash-Secured Put viable: hasta ${csp.contracts} contrato(s).`)
      : csp.state === 'BLOCKED' && !enoughShares
        ? ledger
          ? `${ledgerTag}: según el libro faltarían $${(csp.deficitUSD ?? 0).toFixed(2)} para un Put y hay menos de ${SHARES_PER_CONTRACT} acciones libres. Generación de órdenes deshabilitada.`
          : `Sin colateral suficiente: déficit de $${(csp.deficitUSD ?? 0).toFixed(2)} para un Put y menos de ${SHARES_PER_CONTRACT} acciones libres. Generación de órdenes deshabilitada.`
        : 'Sin recomendación factible con los datos disponibles.';
  return {
    status: 'AVAILABLE', availableShares, cc, csp, recommended, cashBasis: snapshot.cashBasis,
    canPreviewOrder: recommended !== 'NONE' && previewContracts >= 1, previewContracts, headline,
  };
}
