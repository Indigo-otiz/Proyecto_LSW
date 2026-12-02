import { describe, expect, it, vi } from 'vitest';
import type { BrokerCredentials } from '@sixseven/contracts';
import { AlpacaPaperBrokerAdapter as AlpacaPaperReader } from '../../projects/rest-api/options_api/src/adapters/brokers/alpaca/alpacaPaperAdapter.js';
import { BrokerReadService } from '../../projects/rest-api/options_api/src/services/brokers/brokerReadService.js';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';

// v2-paper-composicion-aislada · ISO-13: lectura de posiciones de Alpaca para verificar las acciones de Covered Call.
// SOLO dobles de fetch (sin red). No acredita nada del broker real: prueba el contrato de lectura y la regla «sin lectura confiable → null».
const creds: BrokerCredentials = { apiKey: 'PKTESTKEY12345', secretKey: 'SKTESTSECRET67890', paper: true, baseUrl: 'https://paper-api.alpaca.markets' };
const reply = (status: number, body: unknown) => vi.fn(async () => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response);
const eq = (symbol: string, qty: string, extra: Record<string, unknown> = {}) => ({ symbol, asset_class: 'us_equity', side: 'long', qty, qty_available: qty, ...extra });
const svc = (fetchFn: ReturnType<typeof reply>) => new BrokerReadService(new Map([['ALPACA', new AlpacaPaperReader({ fetchFn })]]) as never, new InMemoryF2ARepository());

describe('AlpacaPaperReader / BrokerReadService.getShares (ISO-13)', () => {
  it('solo hace GET /v2/positions con las cabeceras de la cuenta, sin cuerpo', async () => {
    const f = reply(200, []);
    await new AlpacaPaperReader({ fetchFn: f }).getPositions(creds);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://paper-api.alpaca.markets/v2/positions');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({ 'APCA-API-KEY-ID': 'PKTESTKEY12345', 'APCA-API-SECRET-KEY': 'SKTESTSECRET67890' });
  });

  it('suma solo acciones largas del símbolo y descuenta lo comprometido (qty_available)', async () => {
    const s = svc(reply(200, [
      eq('SPY', '300'), eq('SPY', '200', { qty_available: '100' }),
      eq('SPY', '50', { side: 'short' }), { symbol: 'SPY261218C00500000', asset_class: 'us_option', side: 'long', qty: '5', qty_available: '5' },
      eq('QQQ', '900'),
    ]));
    expect(await s.getShares('ALPACA', 'SPY', creds)).toBe(400);
    expect(await s.getShares('ALPACA', 'spy', creds)).toBe(400);
  });

  it('W1: el filtro asset_class es independiente del símbolo: un activo no us_equity con símbolo normal no cuenta', async () => {
    const s = svc(reply(200, [eq('SPY', '100'), eq('SPY', '1000', { asset_class: 'crypto' }), eq('SPY', '500', { asset_class: 'us_option' }), eq('SPY', '700', { asset_class: undefined })]));
    expect(await s.getShares('ALPACA', 'SPY', creds)).toBe(100);
  });

  it.each([['abc'], ['NaN'], ['Infinity'], ['-1']])('W1: qty_available %j no válido → el lector lanza AlpacaReadError y getShares es null (no 0 ni aprobación)', async (bad) => {
    const body = [eq('SPY', '500', { qty_available: bad })];
    await expect(new AlpacaPaperReader({ fetchFn: reply(200, body) }).getPositions(creds)).rejects.toMatchObject({ name: 'AlpacaReadError' });
    expect(await svc(reply(200, body)).getShares('ALPACA', 'SPY', creds)).toBeNull();
  });

  it('S3: cantidad fraccionaria se redondea a la baja (99.9 → 99)', async () => {
    expect(await svc(reply(200, [eq('SPY', '99.9')])).getShares('ALPACA', 'SPY', creds)).toBe(99);
  });

  it.each([[NaN], [Infinity], [-5], [1.5], [Number.MAX_SAFE_INTEGER + 1]])('W2: un lector futuro que entregue %s → getShares null: Covered Call permanece fail-closed', async (q) => {
    const reader = { brokerId: 'WEBULL', getPositions: async () => ({ provenance: 'BROKER_RESPONSE', positions: [{ symbol: 'SPY', quantity: q }] }), listOrders: async () => ({ provenance: 'BROKER_RESPONSE', orders: [] }) };
    const s = new BrokerReadService(new Map([['WEBULL', reader]]) as never, new InMemoryF2ARepository());
    expect(await s.getShares('WEBULL', 'SPY', creds)).toBeNull();
  });

  it('W2: un total que desborda el entero seguro → null', async () => {
    const reader = { brokerId: 'IBKR', getPositions: async () => ({ provenance: 'BROKER_RESPONSE', positions: [{ symbol: 'SPY', quantity: Number.MAX_SAFE_INTEGER }, { symbol: 'SPY', quantity: 10 }] }), listOrders: async () => ({ provenance: 'BROKER_RESPONSE', orders: [] }) };
    expect(await new BrokerReadService(new Map([['IBKR', reader]]) as never, new InMemoryF2ARepository()).getShares('IBKR', 'SPY', creds)).toBeNull();
  });

  it('una lectura válida sin posiciones es 0 acciones (lectura confiable), no null', async () => {
    expect(await svc(reply(200, [])).getShares('ALPACA', 'SPY', creds)).toBe(0);
  });

  it.each([
    ['HTTP 401 aunque el cuerpo parezca válido', () => reply(401, [eq('SPY', '500')])],
    ['HTTP 500', () => reply(500, [])],
    ['HTTP 201 (no es 200)', () => reply(201, [eq('SPY', '500')])],
    ['cuerpo que no es una lista', () => reply(200, { positions: [] })],
    ['cantidad negativa', () => reply(200, [eq('SPY', '-5')])],
    ['cantidad no numérica', () => reply(200, [eq('SPY', 'abc')])],
    ['posición sin símbolo', () => reply(200, [{ asset_class: 'us_equity', side: 'long', qty: '100' }])],
    ['red caída', () => vi.fn(async () => { throw new Error('ECONNRESET'); }) as unknown as ReturnType<typeof reply>],
  ])('%s → sin lectura confiable: getShares devuelve null (nunca 0)', async (_n, make) => {
    expect(await svc(make()).getShares('ALPACA', 'SPY', creds)).toBeNull();
  });

  it('el lector lanza AlpacaReadError (no un error genérico) ante un cuerpo que no es lista', async () => {
    await expect(new AlpacaPaperReader({ fetchFn: reply(200, { positions: [] }) }).getPositions(creds)).rejects.toMatchObject({ name: 'AlpacaReadError' });
  });

  it('un broker sin lector (Webull, IBKR) → null: Covered Call no se aprueba', async () => {
    expect(await svc(reply(200, [eq('SPY', '500')])).getShares('WEBULL', 'SPY', creds)).toBeNull();
    expect(await svc(reply(200, [eq('SPY', '500')])).getShares('IBKR', 'SPY', creds)).toBeNull();
  });

  it('destino fuera de la lista PAPER: se rechaza antes de cualquier petición', async () => {
    const f = reply(200, []);
    await expect(new AlpacaPaperReader({ fetchFn: f }).getPositions({ ...creds, baseUrl: 'https://api.alpaca.markets' })).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });

  it('listOrders mapea las órdenes abiertas con identificador del broker', async () => {
    const r = await new AlpacaPaperReader({ fetchFn: reply(200, [{ id: 'abc-1', symbol: 'SPY261218C00500000', status: 'new', filled_qty: '0' }]) }).listOrders(creds);
    expect(r).toEqual({ provenance: 'BROKER_RESPONSE', orders: [{ brokerOrderId: 'abc-1', symbol: 'SPY261218C00500000', status: 'new', filledQuantity: 0 }] });
  });
});
