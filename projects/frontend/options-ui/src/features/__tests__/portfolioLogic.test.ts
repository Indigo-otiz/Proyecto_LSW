import { describe, it, expect } from 'vitest';
import {
  buildConnectedSnapshot,
  buildEducationalSnapshot,
  committedSharesFor,
  evaluateRecommendation,
} from '../screener/portfolioLogic';

const edu = (over: Partial<Parameters<typeof buildEducationalSnapshot>[0]> = {}) =>
  buildEducationalSnapshot({ sharesOwned: 250, committedShares: 0, averageCostBasis: 90, freeCash: 5000, ...over });

describe('Modo 3: acciones libres y Covered Call (task 6.1)', () => {
  it('availableShares = sharesOwned - committedShares y contratos = floor(libres / 100)', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 250, committedShares: 50 }), { ccStrike: 100 });
    expect(r.availableShares).toBe(200);
    expect(r.cc).toMatchObject({ state: 'FEASIBLE', contracts: 2 });
    expect(r.recommended).toBe('COVERED_CALL');
    expect(r.canPreviewOrder).toBe(true);
    expect(r.previewContracts).toBe(2);
  });

  it('las acciones comprometidas nunca producen cifras negativas', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 100, committedShares: 300 }), { ccStrike: 100 });
    expect(r.availableShares).toBe(0);
    expect(r.cc.state).toBe('BLOCKED');
  });

  it('protección de precio: strike >= costo promedio permitido; menor se bloquea (frontera inclusiva)', () => {
    expect(evaluateRecommendation(edu({ averageCostBasis: 100 }), { ccStrike: 100 }).cc.state).toBe('FEASIBLE');
    const below = evaluateRecommendation(edu({ averageCostBasis: 100 }), { ccStrike: 99.99 });
    expect(below.cc.state).toBe('BLOCKED');
    expect(below.cc.reasons[0]).toContain('pérdida patrimonial');
  });

  it('99 acciones libres no alcanzan un contrato (frontera) y se informa el faltante', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 99 }), { ccStrike: 100, cspStrike: 50 });
    expect(r.cc.state).toBe('BLOCKED');
    expect(r.cc.reasons[0]).toContain('faltan 1');
  });

  it('sin strike de CC no se puede verificar la protección (UNAVAILABLE, no se asume)', () => {
    expect(evaluateRecommendation(edu(), {}).cc.state).toBe('UNAVAILABLE');
  });
});

describe('Modo 3: efectivo libre y Cash-Secured Put (task 6.2)', () => {
  it('contratos CSP = floor(efectivo / (100 x strike)); se sugiere CSP si hay <100 acciones libres', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 20, freeCash: 25_000 }), { cspStrike: 100 });
    expect(r.csp).toMatchObject({ state: 'FEASIBLE', contracts: 2, requiredCollateralPerContractUSD: 10_000, deficitUSD: 0 });
    expect(r.recommended).toBe('CASH_SECURED_PUT');
    expect(r.previewContracts).toBe(2);
  });

  it('con 100+ acciones libres y strike protegido, la recomendación es Covered Call aunque haya efectivo', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 100, freeCash: 50_000, averageCostBasis: 80 }), { ccStrike: 90, cspStrike: 100 });
    expect(r.recommended).toBe('COVERED_CALL');
  });

  it('déficit exacto en dólares si falta colateral y se deshabilita la generación de órdenes', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 0, freeCash: 9_500.5 }), { cspStrike: 100 });
    expect(r.csp.state).toBe('BLOCKED');
    expect(r.csp.deficitUSD).toBe(499.5);
    expect(r.csp.reasons[0]).toContain('Déficit: $499.50');
    expect(r.recommended).toBe('NONE');
    expect(r.canPreviewOrder).toBe(false);
    expect(r.previewContracts).toBe(0);
    expect(r.headline).toContain('$499.50');
  });

  it('efectivo exactamente igual al colateral alcanza un contrato', () => {
    expect(evaluateRecommendation(edu({ sharesOwned: 0, freeCash: 10_000 }), { cspStrike: 100 }).csp.contracts).toBe(1);
  });

  it('si el CC está bloqueado por costo promedio pero hay efectivo y >=100 acciones, no se cae silenciosamente a CSP', () => {
    const r = evaluateRecommendation(edu({ sharesOwned: 150, averageCostBasis: 120, freeCash: 50_000 }), { ccStrike: 100, cspStrike: 100 });
    expect(r.cc.state).toBe('BLOCKED');
    expect(r.recommended).toBe('NONE');
  });
});

describe('Modo 3: PORTFOLIO_UNAVAILABLE (task 6.3)', () => {
  it('sin cuenta conectada no hay simulaciones ficticias', () => {
    const snap = buildConnectedSnapshot(null, null, null, 'AAPL');
    const r = evaluateRecommendation(snap, { ccStrike: 100, cspStrike: 100 });
    expect(snap.status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(r.status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(r.recommended).toBe('NONE');
    expect(r.canPreviewOrder).toBe(false);
    expect(r.headline).toContain('PORTFOLIO_UNAVAILABLE');
  });

  it('un fallo del endpoint de saldo lleva a PORTFOLIO_UNAVAILABLE con el motivo', () => {
    const snap = buildConnectedSnapshot('acc-1', { available: false, reason: 'HTTP 500' }, null, 'AAPL');
    expect(snap.status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(snap.reasons.join(' ')).toContain('HTTP 500');
    expect(snap.freeCash).toBeNull();
  });

  it('cuenta conectada: el efectivo es real pero acciones y costo promedio NO se asumen', () => {
    const snap = buildConnectedSnapshot('acc-1', { available: true, freeCashUSD: 30_000 }, { available: true, positions: [] }, 'AAPL');
    expect(snap).toMatchObject({ status: 'AVAILABLE', origin: 'CONNECTED_ACCOUNT', sharesOwned: null, averageCostBasis: null, freeCash: 30_000 });
    const r = evaluateRecommendation(snap, { ccStrike: 100, cspStrike: 100 });
    expect(r.cc.state).toBe('UNAVAILABLE');
    expect(r.csp.state).toBe('FEASIBLE');
    expect(r.recommended).toBe('CASH_SECURED_PUT'); // availableShares null -> no hay 100 acciones demostrables
    expect(snap.reasons.join(' ')).toContain('no expone tenencia');
  });

  it('descuenta acciones comprometidas por Covered Calls abiertas del símbolo', () => {
    const positions = [
      { symbol: 'AAPL', strategyType: 'COVERED_CALL', status: 'FILLED', contractsCount: 2 },
      { symbol: 'AAPL', strategyType: 'COVERED_CALL', status: 'CANCELLED', contractsCount: 5 },
      { symbol: 'AAPL', strategyType: 'CASH_SECURED_PUT', status: 'FILLED', contractsCount: 7 },
      { symbol: 'MSFT', strategyType: 'COVERED_CALL', status: 'FILLED', contractsCount: 9 },
    ];
    expect(committedSharesFor(positions, 'aapl')).toBe(200);
  });

  it('simulación educativa: valores inválidos -> PORTFOLIO_UNAVAILABLE y rotulada como simulación', () => {
    expect(buildEducationalSnapshot({ sharesOwned: -1, committedShares: 0, averageCostBasis: 1, freeCash: 1 }).status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(buildEducationalSnapshot({ sharesOwned: Number.NaN, committedShares: 0, averageCostBasis: 1, freeCash: 1 }).status).toBe('PORTFOLIO_UNAVAILABLE');
    const ok = edu();
    expect(ok.origin).toBe('EDUCATIONAL_SIMULATION');
    expect(ok.reasons[0]).toContain('no provienen de una cuenta conectada');
  });
});

describe('Modo 3: costo promedio opcional en la simulación educativa (EDU-2)', () => {
  const eduNullCost = (over: Partial<Parameters<typeof buildEducationalSnapshot>[0]> = {}) =>
    buildEducationalSnapshot({ sharesOwned: 0, committedShares: 0, averageCostBasis: null, freeCash: 10_000, ...over });

  it('costo null: la simulación sigue disponible y el CSP es evaluable', () => {
    const snap = eduNullCost();
    expect(snap).toMatchObject({ status: 'AVAILABLE', averageCostBasis: null, cashBasis: 'USER_INPUT' });
    const r = evaluateRecommendation(snap, { cspStrike: 100 });
    expect(r.csp).toMatchObject({ state: 'FEASIBLE', contracts: 1 });
    expect(r.recommended).toBe('CASH_SECURED_PUT');
  });

  it('costo null no es 0: con 100+ acciones libres el CC queda UNAVAILABLE por costo desconocido', () => {
    const r = evaluateRecommendation(eduNullCost({ sharesOwned: 100 }), { ccStrike: 1, cspStrike: 100 });
    expect(r.cc.state).toBe('UNAVAILABLE');
    expect(r.cc.reasons[0]).toContain('Costo promedio desconocido');
    expect(r.recommended).toBe('NONE'); // no se cae silenciosamente a CSP
  });

  it('costo 0 explícito sigue siendo válido y se usa como 0', () => {
    const snap = eduNullCost({ sharesOwned: 100, averageCostBasis: 0 });
    expect(snap.averageCostBasis).toBe(0);
    expect(evaluateRecommendation(snap, { ccStrike: 1 }).cc.state).toBe('FEASIBLE');
  });

  it('un costo presente pero inválido invalida la simulación y se nombra el campo', () => {
    for (const bad of [-1, Number.NaN]) {
      const snap = eduNullCost({ averageCostBasis: bad });
      expect(snap.status).toBe('PORTFOLIO_UNAVAILABLE');
      expect(snap.reasons[0]).toContain('Costo promedio');
      expect(snap.reasons[0]).not.toContain('Efectivo libre');
    }
  });

  it('varios campos inválidos se listan por su etiqueta visible y el motivo conserva "no negativos"', () => {
    const snap = buildEducationalSnapshot({ sharesOwned: -5, committedShares: 0, averageCostBasis: null, freeCash: Number.NaN });
    expect(snap.status).toBe('PORTFOLIO_UNAVAILABLE');
    expect(snap.reasons[0]).toContain('Acciones en cartera');
    expect(snap.reasons[0]).toContain('Efectivo libre');
    expect(snap.reasons[0]).not.toContain('Acciones comprometidas');
    expect(snap.reasons[0]).toContain('números no negativos');
  });
});
