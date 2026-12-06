// Local→PR #205: endurecimiento tras la verificación independiente. Dobles de prueba; ningún broker real, ninguna transmisión.
import { describe, expect, it, vi } from 'vitest';
import type { BrokerOrderIntent } from '@sixseven/contracts';
import { OrderIntentController } from '../../projects/rest-api/options_api/src/controllers/f2a/orderIntentController.js';
import { OrderIntentService } from '../../projects/rest-api/options_api/src/services/f2a/orderIntentService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { WebullPaperBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/webull/webullPaperAdapter.js';
import { AlpacaAnalysisEvidenceService } from '../../projects/rest-api/options_api/src/services/brokers/alpacaAnalysisEvidence.js';
import { ibkrToReads } from '../../projects/rest-api/options_api/src/services/f2a/brokerPreflightReaders.js';
import { IbkrTwsBrokerAdapter } from '../../projects/rest-api/options_api/src/adapters/brokers/ibkr/ibkrTwsBrokerAdapter.js';

const NOW = '2026-12-05T18:00:00.000Z';
const intent = (over: Partial<BrokerOrderIntent> = {}): BrokerOrderIntent => ({
  id: '11111111-1111-4111-8111-111111111111', clientOrderId: 'hardening-0001', accountId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', ownerRef: 'a@x.com', broker: 'WEBULL',
  strategyType: 'CASH_SECURED_PUT', symbol: 'NVDA', optionSymbol: 'NVDA270115P00120000', orderAction: 'SELL_TO_OPEN', contractsCount: 1,
  strikeCents: 12000, limitPriceCents: 400, orderType: 'LIMIT', requiredCollateralCents: 1_200_000, requiredShares: 0, status: 'CREATED',
  brokerOrderId: null, filledQuantity: 0, filledAvgPriceCents: null, lastErrorMessage: null, createdAt: NOW, updatedAt: NOW, ...over,
} as BrokerOrderIntent);

describe('hallazgo 1 · alcance acotado con LOCAL_OPTIONS_BROKERS (P-1 cerrada)', () => {
  const outside = (policy: any, i: BrokerOrderIntent) => {
    const repo = new InMemoryF2ARepository();
    const c: any = new OrderIntentController(new OrderIntentService(repo, repo, repo), undefined, undefined, undefined, policy);
    return c.outsideScope(i) as boolean;
  };
  const policy = { enabledBrokers: new Set(['ALPACA', 'WEBULL', 'IBKR']), scopedToAlpacaPaperOptions: true };
  it('una compra de acciones de Webull queda FUERA del alcance aunque Webull esté habilitado para opciones', () => {
    expect(outside(policy, intent({ strategyType: 'SPOT_STOCK' as any, orderAction: 'BUY', optionSymbol: '' }))).toBe(true);
  });
  it('una CSP de apertura de un broker habilitado queda dentro; la de un broker no habilitado, fuera', () => {
    expect(outside(policy, intent())).toBe(false);
    expect(outside({ ...policy, enabledBrokers: new Set(['ALPACA']) }, intent())).toBe(true);
  });
  it('el alcance original (solo Alpaca) no cambia', () => {
    const only = { enabledBrokers: new Set(['ALPACA']), scopedToAlpacaPaperOptions: true };
    expect(outside(only, intent({ broker: 'ALPACA' }))).toBe(false);
    expect(outside(only, intent({ broker: 'IBKR' }))).toBe(true);
  });
  it('sin alcance acotado (P-1 abierta como en main) no se restringe nada', () => {
    expect(outside({ enabledBrokers: new Set(['ALPACA']) }, intent({ strategyType: 'SPOT_STOCK' as any, orderAction: 'BUY' }))).toBe(false);
  });
});

describe('hallazgos 2 y 3 · lecturas crudas de Webull (fallo cerrado)', () => {
  const creds = { apiKey: 'K', secretKey: 'S', paper: true, accountId: 'ACC1' } as any;
  const adapterFor = (handler: (path: string, query: URLSearchParams) => unknown) => new WebullPaperBrokerAdapter({
    fetchFn: (async (url: string) => {
      const u = new URL(String(url));
      return new Response(JSON.stringify(handler(u.pathname, u.searchParams)), { status: 200 });
    }) as any,
  });
  it('usa la ruta oficial de órdenes abiertas', async () => {
    const seen: string[] = [];
    await adapterFor((p) => { seen.push(p); return { data: [] }; }).readRawOrders(creds);
    expect(seen).toEqual(['/trading/orders/open-orders/list']);
  });
  it('recorre las páginas por cursor y junta todas las órdenes', async () => {
    const a = adapterFor((_p, q) => q.get('pagination_key') === 'P2' ? { data: [{ id: 2 }] } : { data: [{ id: 1 }], pagination_key: 'P2' });
    expect((await a.readRawOrders(creds)).map((o: any) => o.id)).toEqual([1, 2]);
  });
  it('un cursor que no avanza o infinito es error, nunca una lista parcial', async () => {
    await expect(adapterFor(() => ({ data: [{ id: 1 }], pagination_key: 'SAME' })).readRawOrders(creds)).rejects.toThrow(/cursor|páginas/);
  });
  it('una forma desconocida de órdenes o de posiciones es error, no «sin obligaciones»', async () => {
    await expect(adapterFor(() => ({ weird: [] })).readRawOrders(creds)).rejects.toThrow(/no reconocida/);
    await expect(adapterFor(() => ({ weird: [{ type: 'OPTION', qty: -5 }] })).readRawPositions(creds)).rejects.toThrow(/no reconocida/);
  });
  it('una lista vacía legítima de posiciones sigue siendo vacía', async () => {
    expect(await adapterFor(() => ({ data: [] })).readRawPositions(creds)).toEqual([]);
  });
});

describe('hallazgo 4 · identidad de la cuenta en la evidencia de análisis', () => {
  const own = { ok: true as const, accountId: 'acc', accountNumber: 'DU111111', broker: 'IBKR_GATEWAY', credentials: { apiKey: 'h', secretKey: 'x' } };
  const q = { email: 'a@b.test', accountId: 'acc', datastore: 'POSTGRES_SUPABASE' as const, symbol: 'IWM' };
  const reads = (num: string, currency = 'USD') => ({ account: { account_number: num, currency, cash: '1000', options_buying_power: '1000' }, positions: [], orders: [] });
  it('si el broker devuelve OTRA cuenta, 409 y nunca su efectivo', async () => {
    const s = new AlpacaAnalysisEvidenceService(async () => own, fetch, () => NOW, { IBKR: async () => reads('DU999999') as any });
    await expect(s.read(q)).rejects.toMatchObject({ status: 409 });
  });
  it('la cuenta vinculada coincide (sin distinguir mayúsculas) y la divisa debe ser USD', async () => {
    const ok = new AlpacaAnalysisEvidenceService(async () => own, fetch, () => NOW, { IBKR: async () => reads('du111111') as any });
    expect((await ok.read(q)).evidence.availableCash.value).toBe(1000);
    const eur = new AlpacaAnalysisEvidenceService(async () => own, fetch, () => NOW, { IBKR: async () => reads('DU111111', 'EUR') as any });
    await expect(eur.read(q)).rejects.toMatchObject({ status: 409 });
  });
});

describe('hallazgo 5 · multiplicador y moneda de las opciones de IBKR', () => {
  const acct = { accountId: 'DU1', currency: 'USD', TotalCashValue: '1000' };
  const put = (extra: object) => ({ position: -1, averageCost: 1, secType: 'OPT', symbol: 'NVDA', right: 'P', strike: 100, lastTradeDateOrContractMonth: '20270115', ...extra });
  const known = (extra: object) => {
    const r = ibkrToReads({ account: acct, positions: { items: [put(extra)] }, orders: { items: [] } })!;
    return r.positions.every((p: any) => p.asset_class === 'us_option');
  };
  it('multiplicador 100 y USD se reconocen', () => { expect(known({ multiplier: '100', currency: 'USD' })).toBe(true); });
  it('multiplicador distinto, moneda distinta o datos ausentes bloquean', () => {
    expect(known({ multiplier: '10', currency: 'USD' })).toBe(false);
    expect(known({ multiplier: '100', currency: 'EUR' })).toBe(false);
    expect(known({})).toBe(false);
  });
  it('acciones en moneda distinta de USD bloquean', () => {
    const r = ibkrToReads({ account: acct, positions: { items: [{ position: 10, averageCost: 1, secType: 'STK', symbol: 'SAP', currency: 'EUR' }] }, orders: { items: [] } })!;
    expect((r.positions[0] as any).asset_class).not.toBe('us_equity');
  });
  it('efectivo negativo no se acepta', () => {
    expect(ibkrToReads({ account: { ...acct, TotalCashValue: '-1' }, positions: { items: [] }, orders: { items: [] } })).toBeNull();
  });
});

describe('hallazgo 6 · la lectura de IBKR respeta la configuración y no tiene cuenta por defecto', () => {
  it('sin cuenta explícita ni configurada, error de configuración (sin cuenta por defecto)', async () => {
    await expect(new IbkrTwsBrokerAdapter().readRaw({ apiKey: '127.0.0.1', secretKey: 'x', paper: true } as any, 'account')).rejects.toThrow(/no configurada/);
  });
  it('apiKey con forma de host nunca se toma como cuenta; accountNumber explícito manda', async () => {
    const transport = { read: vi.fn(async () => ({ accountId: 'DU1' })) };
    const a = new IbkrTwsBrokerAdapter({ transport: transport as any, defaultPort: 4002 });
    await a.readRaw({ apiKey: '127.0.0.1:4002', secretKey: 'x', paper: true, accountNumber: 'DU1' } as any, 'account');
    expect(transport.read).toHaveBeenCalled();
  });
});
