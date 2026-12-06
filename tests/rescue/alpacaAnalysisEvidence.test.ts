import { describe, it, expect, vi } from 'vitest';
import { AlpacaAnalysisEvidenceService } from '../../projects/rest-api/options_api/src/services/brokers/alpacaAnalysisEvidence.js';
import { AccountAnalysisEvidenceController } from '../../projects/rest-api/options_api/src/controllers/f2a/accountAnalysisEvidenceController.js';
import { createCallerGuard } from '../../projects/rest-api/options_api/src/security/callerGuard.js';
import { issueAccessTokenV2 } from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { evaluateRecommendation } from '../../projects/frontend/options-ui/src/features/screener/portfolioLogic.js';
const at = '2026-11-19T21:00:00.000Z';
const resolve = async () => ({ ok: true as const, accountId: 'owned', accountNumber: 'OWN-TEST',
  broker: 'ALPACA', credentials: { apiKey: 'TEST_KEY', secretKey: 'TEST_SECRET' } });
function setup(over: { orders?: unknown[]; positions?: unknown[]; account?: Record<string, unknown> } = {}) {
  const values: Record<string, unknown> = {
    account: { account_number: 'OWN-TEST', currency: 'USD', cash: '50000.00', options_buying_power: '40000.00', ...over.account },
    positions: over.positions ?? [{ symbol: 'AAPL', asset_class: 'us_equity', side: 'long', qty: '150', qty_available: '125', avg_entry_price: '100.00' }],
    orders: over.orders ?? [],
  };
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    expect(u.origin).toBe('https://paper-api.alpaca.markets');
    expect(init?.method).toBe('GET');
    return new Response(JSON.stringify(values[u.pathname.split('/').at(-1)!]), { status: 200 });
  });
  return { fetcher, service: new AlpacaAnalysisEvidenceService(resolve, fetcher as typeof fetch, () => at) };
}
const query = { email: 'fixture@local.test', accountId: 'owned', datastore: 'POSTGRES_SUPABASE' as const, symbol: 'AAPL' };
function response() {
  const res: any = { locals: {}, setHeader: vi.fn(), json: vi.fn() };
  res.status = vi.fn(() => res);
  return res;
}
describe('Alpaca analysis-only account evidence', () => {
  it('uses qty_available rather than qty, retains cost/date, caps cash by options power and never declares willingness', async () => {
    const { service, fetcher } = setup(); const r = await service.read(query);
    expect(r.evidence.availableShares).toMatchObject({ value: 125, observedAt: at });
    expect(r.portfolio.ownedShares).toBe(150); expect(r.portfolio.committedShares).toBe(25);
    expect(r.evidence.averageCostPerShare.value).toBe(100); expect(r.evidence.availableCash.value).toBe(40000);
    expect(r.evidence.willingToOwn).toBeNull(); expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('missing qty_available remains unknown even with 100 owned shares', async () => {
    const r = await setup({ positions: [{ symbol: 'AAPL', asset_class: 'us_equity', side: 'long', qty: '100', avg_entry_price: '80' }] }).service.read(query);
    expect(r.portfolio.ownedShares).toBe(100); expect(r.evidence.availableShares.value).toBeNull();
    expect(r.portfolio.committedShares).toBeNull();
    expect(r.limitations).toContain('SHARE_AVAILABILITY_QTY_AVAILABLE_NOT_PROVIDED');
  });
  it('open external orders and derivative obligations block availability instead of guessing zero commitments', async () => {
    for (const over of [{ orders: [{ id: 'external' }] }, { positions: [{ symbol: 'AAPL261218C00150000', asset_class: 'us_option', qty: '-1' }] }]) {
      const r = await setup(over).service.read(query);
      expect(r.evidence.availableShares.value).toBeNull(); expect(r.evidence.availableCash.value).toBeNull();
      expect(r.portfolio.committedShares).toBeNull();
    }
  });
  const cspOrder = (over: Record<string, unknown> = {}) => ({ id: 'o1', asset_class: 'us_option', symbol: 'MSFT270115P00400000', side: 'sell', position_intent: 'sell_to_open', order_class: 'simple', status: 'new', qty: '1', filled_qty: '0', ...over });
  it('una CSP abierta de OTRO símbolo reserva su colateral (strike x 100) sin invalidar el efectivo ni las acciones de AAPL', async () => {
    const r = await setup({ orders: [cspOrder()] }).service.read(query);
    expect(r.commitments.status).toBe('COMPLETE');
    expect(r.evidence.availableCash.value).toBe(10000); // min(50000 − 40000 de reserva, 40000)
    expect(r.evidence.availableShares.value).toBe(125);
    expect(r.portfolio.reservedForShortPuts).toBe(40000);
    expect(r.limitations).toContain('OPEN_OPTION_ORDERS_COLLATERAL_RESERVED');
  });
  it('solo la parte sin ejecutar de la orden reserva colateral', async () => {
    const r = await setup({ orders: [cspOrder({ qty: '2', filled_qty: '1' })] }).service.read(query);
    expect(r.portfolio.reservedForShortPuts).toBe(40000);
  });
  it('cualquier otra orden abierta (compra de acciones, mleg, sin intención o con símbolo inválido) sigue invalidando la capacidad', async () => {
    for (const order of [
      { id: 'x', asset_class: 'us_equity', symbol: 'AAPL', side: 'buy', qty: '10' }, cspOrder({ order_class: 'mleg' }),
      cspOrder({ position_intent: undefined }), cspOrder({ symbol: 'BAD' }), cspOrder({ qty: '1.5' }),
    ]) {
      const r = await setup({ orders: [cspOrder(), order] }).service.read(query);
      expect(r.commitments.status).toBe('UNAVAILABLE'); expect(r.evidence.availableCash.value).toBeNull();
    }
  });
  it('un call pendiente sin acciones suficientes no se normaliza y con acciones compromete 100 por contrato', async () => {
    const call = cspOrder({ symbol: 'AAPL270115C00400000' });
    expect((await setup({ orders: [call] }).service.read(query)).commitments.status).toBe('COMPLETE'); // 150 acciones cubren 1 contrato
    expect((await setup({ orders: [call] }).service.read(query)).evidence.availableShares.value).toBe(50); // min(125 libres, 150 − 100 prometidas)
    expect((await setup({ orders: [cspOrder({ symbol: 'AAPL270115C00400000', qty: '2' })] }).service.read(query)).commitments.status).toBe('UNAVAILABLE');
  });
  it('unknown share restrictions block CC while independently verified cash still permits CSP analysis', () => {
    const recommendation = evaluateRecommendation({ status: 'AVAILABLE', origin: 'CONNECTED_ACCOUNT',
      sharesOwned: 100, committedShares: null, averageCostBasis: 80, freeCash: 40000,
      cashBasis: 'BROKER', reasons: [] }, { ccStrike: 150, cspStrike: 100 });
    expect(recommendation.cc.state).toBe('UNAVAILABLE');
    expect(recommendation.csp.state).toBe('FEASIBLE');
    expect(recommendation.csp.contracts).toBe(4);
  });
  it('does not replace missing average cost or options buying power with zero/margin power', async () => {
    const r = await setup({ account: { options_buying_power: null, buying_power: '999999999.00' },
      positions: [{ symbol: 'AAPL', asset_class: 'us_equity', side: 'long', qty: '100', qty_available: '100' }] }).service.read(query);
    expect(r.evidence.averageCostPerShare.value).toBeNull(); expect(r.evidence.availableCash.value).toBeNull();
  });
  it.each(['short', undefined])('positive quantities with side=%s never prove shares or cash availability', async (side) => {
    const r = await setup({ positions: [{ symbol: 'AAPL', asset_class: 'us_equity', side,
      qty: '100', qty_available: '100', avg_entry_price: '80' }] }).service.read(query);
    expect(r.portfolio.ownedShares).toBeNull();
    expect(r.portfolio.committedShares).toBeNull();
    expect(r.evidence.availableShares.value).toBeNull();
    expect(r.evidence.availableCash.value).toBeNull();
    expect(r.evidence.averageCostPerShare.value).toBeNull();
    expect(r.commitments.status).toBe('UNAVAILABLE');
    expect(r.limitations).toContain('SHORT_OR_NON_EQUITY_OBLIGATIONS_NOT_NORMALIZED');
  });
  // SIXSEVEN_RESCUE_SHORT_OPTIONS_V1 — synthetic fixtures; short options are normalized conservatively.
  const stock = (symbol: string, qty: string, qtyAvailable = qty) => ({ symbol, asset_class: 'us_equity', side: 'long', qty, qty_available: qtyAvailable, avg_entry_price: '100' });
  const opt = (symbol: string, side: 'short' | 'long', qty: string) => ({ symbol, asset_class: 'us_option', side, qty });
  it('a covered short put reserves its strike x 100 from cash and keeps the account complete (no double counting with options power)', async () => {
    const r = await setup({ account: { cash: '100000.00', options_buying_power: '99000.00' },
      positions: [stock('AAPL', '30'), opt('AAPL261218P00275000', 'short', '-1'), stock('KO', '10')] }).service.read(query);
    expect(r.commitments.status).toBe('COMPLETE');
    expect(r.evidence.availableCash.value).toBe(72500);               // min(100000 - 27500, 99000)
    expect(r.portfolio.reservedForShortPuts).toBe(27500);
    expect(r.evidence.availableShares.value).toBe(30);
    expect(r.limitations).toContain('CASH_NET_OF_SHORT_PUT_COLLATERAL');
  });
  it('options buying power still caps cash when it is the lower figure; the reserve never makes cash negative', async () => {
    const capped = await setup({ account: { cash: '100000.00', options_buying_power: '50000.00' },
      positions: [stock('AAPL', '30'), opt('AAPL261218P00275000', 'short', '-1')] }).service.read(query);
    expect(capped.evidence.availableCash.value).toBe(50000);
    const exhausted = await setup({ account: { cash: '10000.00', options_buying_power: '90000.00' },
      positions: [stock('AAPL', '30'), opt('AAPL261218P00275000', 'short', '-1')] }).service.read(query);
    expect(exhausted.evidence.availableCash.value).toBe(0);
  });
  it('several short puts add up their reserves', async () => {
    const r = await setup({ account: { cash: '100000.00', options_buying_power: '100000.00' },
      positions: [stock('AAPL', '30'), opt('MSFT261218P00400000', 'short', '-2'), opt('NVDA261218P00130000', 'short', '-1')] }).service.read(query);
    expect(r.portfolio.reservedForShortPuts).toBe(93000);              // 400*100*2 + 130*100
    expect(r.evidence.availableCash.value).toBe(7000);
  });
  it('a covered short call commits 100 shares per contract; a naked short call blocks everything', async () => {
    const covered = await setup({ positions: [stock('AAPL', '250'), opt('AAPL261218C00300000', 'short', '-1')] }).service.read(query);
    expect(covered.commitments.status).toBe('COMPLETE');
    expect(covered.evidence.availableShares.value).toBe(150);          // 250 - 100 committed
    expect(covered.portfolio.committedShares).toBe(100);
    expect(covered.portfolio.shortCallContractsForSymbol).toBe(1);
    const naked = await setup({ positions: [stock('AAPL', '50'), opt('AAPL261218C00300000', 'short', '-1')] }).service.read(query);
    expect(naked.commitments.status).toBe('UNAVAILABLE');
    expect(naked.evidence.availableCash.value).toBeNull(); expect(naked.evidence.availableShares.value).toBeNull();
    expect(naked.limitations).toContain('UNCOVERED_SHORT_CALL');
  });
  it('long options are not obligations and never hedge: the account stays complete with a declared limitation', async () => {
    const r = await setup({ positions: [stock('AAPL', '100'), opt('AAPL261218P00250000', 'long', '2')] }).service.read(query);
    expect(r.commitments.status).toBe('COMPLETE');
    expect(r.limitations).toContain('LONG_OPTIONS_NOT_USED_AS_HEDGE');
    expect(r.portfolio.reservedForShortPuts).toBe(0);
  });
  it.each([
    ['unparsable symbol', opt('AAPL-WEIRD', 'short', '-1')],
    ['side/quantity sign mismatch', opt('AAPL261218P00275000', 'short', '1')],
    ['fractional contracts', opt('AAPL261218P00275000', 'short', '-1.5')],
    ['missing side', { symbol: 'AAPL261218P00275000', asset_class: 'us_option', qty: '-1' }],
    ['non equity asset class', { symbol: 'BTC/USD', asset_class: 'crypto', side: 'long', qty: '1' }],
  ])('%s keeps blocking availability', async (_name, row) => {
    const r = await setup({ positions: [stock('AAPL', '100'), row] }).service.read(query);
    expect(r.commitments.status).toBe('UNAVAILABLE');
    expect(r.evidence.availableCash.value).toBeNull();
    expect(r.limitations).toContain('SHORT_OR_NON_EQUITY_OBLIGATIONS_NOT_NORMALIZED');
  });
  it('rejects a foreign account response', async () => {
    await expect(setup({ account: { account_number: 'FOREIGN' } }).service.read(query))
      .rejects.toMatchObject({ code: 'BROKER_IDENTITY_OR_CURRENCY_MISMATCH' });
  });
  it('unowned and unsupported accounts never perform a broker request', async () => {
    const fetcher = vi.fn();
    const unowned = new AlpacaAnalysisEvidenceService(async () => ({ ok: false, reason: 'ACCOUNT_NOT_OWNED' }), fetcher as typeof fetch);
    await expect(unowned.read(query)).rejects.toMatchObject({ status: 404 });
    const unsupported = new AlpacaAnalysisEvidenceService(async () => ({ ...await resolve(), broker: 'WEBULL' }), fetcher as typeof fetch);
    await expect(unsupported.read(query)).rejects.toMatchObject({ code: 'ANALYSIS_BROKER_NOT_SUPPORTED' });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('the controller fails closed for an unverified caller before reading account data', async () => {
    const service = setup().service; const read = vi.spyOn(service, 'read'); const res = response();
    await new AccountAnalysisEvidenceController(service).read({ headers: {}, params: { accountId: 'owned' }, query: { symbol: 'AAPL' } } as any, res);
    expect(res.status).toHaveBeenCalledWith(401); expect(read).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
  it('the real caller guard rejects a signed datastore conflict before its next handler', () => {
    const key = 'synthetic-test-signing-key'; const res = response(); const next = vi.fn();
    createCallerGuard(key)({ headers: { authorization: 'Bearer ' + issueAccessTokenV2('fixture@local.test', 'POSTGRES_SUPABASE', key),
      'x-datastore-mode': 'MONGODB' }, query: {}, body: {} } as any, res, next);
    expect(res.status).toHaveBeenCalledWith(409); expect(next).not.toHaveBeenCalled();
  });
});
