// R2 · v2-cadena-integridad-cotizacion (FMQ-01…04, CHAIN-I02/I03): mapeo compartido de getSpotQuote/getChainData.
// Respuestas sintéticas por fetch doble: ningún proveedor real.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, verifySpotPayload } from '../../services/api';

const OBS = '2026-11-20T15:00:00.000Z';
const CAP = '2026-11-20T15:00:02.000Z';
const good = (over: Record<string, unknown> = {}) => ({
  symbol: 'AAPL', spotPriceCents: 22423, bidCents: 22420, askCents: 22426, source: 'ALPACA_LIVE_FEED', timestamp: OBS,
  provider: 'ALPACA', priceBasis: 'LAST_TRADE', feed: 'iex', observedAt: OBS, tradeObservedAt: OBS, quoteObservedAt: null, capturedAt: CAP, ...over,
});
let urls: string[] = [];
const respond = (body: unknown, status = 200) => {
  urls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(String(url)); return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }); }));
};
afterEach(() => vi.unstubAllGlobals());

describe('FMQ-01 · valor e identidad verificables', () => {
  it('respuesta válida: convierte céntimos a USD una sola vez y conserva bid/ask, base y feed', async () => {
    respond({ status: 'success', provider: 'ALPACA', data: good() });
    const q = await new ApiClient().getSpotQuote('AAPL', 'ALPACA');
    expect(q.success).toBe(true);
    expect(q.data).toMatchObject({ symbol: 'AAPL', spotPriceUSD: 224.23, bidUSD: 224.2, askUSD: 224.26, source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', priceBasis: 'LAST_TRADE', feed: 'iex', observedAt: OBS, capturedAt: CAP, requestedProvider: 'ALPACA' });
  });
  it.each([
    ['precio ausente', { spotPriceCents: undefined }],
    ['precio null', { spotPriceCents: null }],
    ['precio cero', { spotPriceCents: 0 }],
    ['precio negativo', { spotPriceCents: -100 }],
    ['precio como texto', { spotPriceCents: '22423' }],
    ['precio NaN', { spotPriceCents: Number.NaN }],
    ['símbolo ausente', { symbol: undefined }],
    ['otro símbolo', { symbol: 'MSFT' }],
  ])('%s: no es éxito, no hay número sustituto y el rechazo es local', async (_n, over) => {
    respond({ status: 'success', data: good(over) });
    const q = await new ApiClient().getSpotQuote('AAPL');
    expect(q.success).toBe(false);
    expect(q.data).toBeUndefined();
    expect(q.localRejection).toBeTruthy();
    expect(q.reasonCode).toBeUndefined(); // no se inventa un motivo del servidor
    expect(q.error).toMatch(/^Cotización no verificable: /);
  });
  it('bid/ask ausentes siguen en null (no cero)', async () => {
    respond({ status: 'success', data: good({ bidCents: null, askCents: undefined }) });
    expect((await new ApiClient().getSpotQuote('AAPL')).data).toMatchObject({ bidUSD: null, askUSD: null });
  });
});

describe('FMQ-02 · procedencia recibida distinta de la selección', () => {
  it('metadata parcial: conserva fuente y precio; provider, feed y base omitidos quedan sin informar', async () => {
    respond({ status: 'success', provider: 'ALPACA', data: good({ provider: undefined, feed: undefined, priceBasis: undefined }) });
    const q = await new ApiClient().getSpotQuote('AAPL', 'ALPACA');
    expect(q.success).toBe(true);
    expect(q.data!.provider).toBeUndefined(); // el provider de primer nivel puede ser eco del parámetro pedido
    expect(q.data!.requestedProvider).toBe('ALPACA');
    expect(q.data).not.toHaveProperty('feed');
    expect(q.data).not.toHaveProperty('priceBasis');
  });
  it('sin proveedor pedido, el provider del servidor es su resolución y se conserva', async () => {
    respond({ status: 'success', provider: 'YAHOO_FINANCE', data: good({ provider: undefined, source: 'YAHOO_FINANCE_LIVE' }) });
    expect((await new ApiClient().getSpotQuote('AAPL')).data!.provider).toBe('YAHOO_FINANCE');
  });
  it.each([
    ['proveedor contradictorio', { provider: 'YAHOO_FINANCE' }, 'ALPACA'],
    ['sin fuente', { source: undefined }, undefined],
    ['fuente vacía', { source: '' }, undefined],
    ['fuente de demostración', { source: 'BENCHMARK_MODEL' }, undefined],
  ])('%s: indisponible, sin atribuir el dato al proveedor elegido', async (_n, over, requested) => {
    respond({ status: 'success', data: good(over) });
    const q = await new ApiClient().getSpotQuote('AAPL', requested);
    expect(q.success).toBe(false);
    expect(q.localRejection).toBeTruthy();
  });
});

describe('FMQ-03 · tiempo original sin falsa actualidad', () => {
  it('conserva la fecha original; sin observedAt usa el alias timestamp sin inventar otra', async () => {
    respond({ status: 'success', data: good({ observedAt: undefined }) });
    const q = await new ApiClient().getSpotQuote('AAPL');
    expect(q.data).toMatchObject({ observedAt: OBS, timestamp: OBS, capturedAt: CAP });
  });
  it.each([
    ['sin fecha de observación', { observedAt: undefined, timestamp: undefined }],
    ['fecha inválida', { observedAt: 'ayer', timestamp: undefined }],
    ['observedAt y timestamp contradictorios', { timestamp: '2026-11-20T14:00:00.000Z' }],
    ['observación posterior a su captura', { observedAt: '2026-11-20T15:10:00.000Z', timestamp: '2026-11-20T15:10:00.000Z' }],
    ['capturedAt inválido', { capturedAt: 'pronto' }],
  ])('%s: no verificable con motivo local', async (_n, over) => {
    respond({ status: 'success', data: good(over) });
    const q = await new ApiClient().getSpotQuote('AAPL');
    expect(q.success).toBe(false);
    expect(q.localRejection).toBeTruthy();
  });
  it('sin corte declarado, una observación posterior al reloj de la consulta no es verificable', () => {
    const json = { data: good({ capturedAt: undefined }) };
    expect(verifySpotPayload(json, 'AAPL', undefined, Date.parse(OBS) - 60_000)).toMatchObject({ ok: false });
    expect(verifySpotPayload(json, 'AAPL', undefined, Date.parse(OBS) + 60_000)).toMatchObject({ ok: true });
  });
  it('con corte declarado, un servidor adelantado respecto del cliente no invalida el dato', () => {
    expect(verifySpotPayload({ data: good() }, 'AAPL', undefined, Date.parse(OBS) - 3_600_000)).toMatchObject({ ok: true });
  });
});

describe('FMQ-04 · fallos sin fabricación', () => {
  it('cuota: conserva mensaje, motivo, proveedor y retryAt del servidor', async () => {
    respond({ status: 'error', error: { message: 'ALPACA bloqueado por cuota', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: CAP } }, 503);
    const q = await new ApiClient().getSpotQuote('AAPL', 'ALPACA');
    expect(q).toMatchObject({ success: false, error: 'ALPACA bloqueado por cuota', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: CAP });
    expect(q.localRejection).toBeUndefined();
  });
  it('error de red o cuerpo no JSON: fallo sin datos', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin red'); }));
    expect(await new ApiClient().getSpotQuote('AAPL')).toMatchObject({ success: false, error: 'sin red' });
    respond('<html>', 502);
    expect((await new ApiClient().getSpotQuote('AAPL')).success).toBe(false);
  });
  it('la respuesta no trae variación ni extremos diarios y el cliente no los fabrica', async () => {
    respond({ status: 'success', data: good() });
    const data = (await new ApiClient().getSpotQuote('AAPL')).data as Record<string, unknown>;
    for (const k of ['change', 'changePct', 'dailyChange', 'high', 'low', 'previousClose', 'volume']) expect(data).not.toHaveProperty(k);
  });
});

describe('Cadena · mapeo verificable (CHAIN-I02/I03)', () => {
  const wire = (strike: number, type: 'CALL' | 'PUT', over: Record<string, unknown> = {}) => ({
    symbol: `AAPL261218${type[0]}${String(strike * 1000).padStart(8, '0')}`, underlying: 'AAPL', strikeCents: strike * 100, expirationDate: '2026-12-18',
    optionType: type, bidCents: 140, askCents: 160, midCents: 150, impliedVolatility: 0.3, delta: type === 'CALL' ? 0.4 : -0.3, quoteObservedAt: null, ...over,
  });
  const row = (strike: number, call = {}, put = {}) => ({ strikeCents: strike * 100, call: wire(strike, 'CALL', call), put: wire(strike, 'PUT', put) });
  const ok = (data: unknown[], over: Record<string, unknown> = {}) => ({ status: 'success', source: 'ALPACA_LIVE_FEED', provider: 'ALPACA', data, coverage: { status: 'COMPLETE', pagesFetched: 1, maxPages: 5, pageSize: 100, contractsReceived: 2, withoutQuote: 0, withoutGreeks: 0, unpaired: 0 }, ...over });

  it('sin spot verificable no envía spotCents; con spot válido lo envía', async () => {
    for (const spot of [undefined, 0, Number.NaN, -5]) {
      respond(ok([row(200)]));
      await new ApiClient().getChainData('AAPL', spot as number | undefined, 'ALPACA');
      expect(urls[0]).not.toContain('spotCents');
    }
    respond(ok([row(200)]));
    await new ApiClient().getChainData('AAPL', 224.23, 'ALPACA');
    expect(urls[0]).toContain('spotCents=22423');
  });
  it('conserva contratos válidos, cero publicado y nulos; descarta los de otro contexto y los malformados', async () => {
    respond(ok([
      row(200, { bidCents: 0, impliedVolatility: null, delta: undefined, openInterest: undefined }),
      row(205, { underlying: 'MSFT' }),
      row(210, {}, { expirationDate: '2027-01-15' }),
      row(215, { optionType: 'PUT' }),
      row(220, {}, { askCents: '150' }),
      { strikeCents: null, call: wire(225, 'CALL'), put: wire(225, 'PUT') },
    ]));
    const res = await new ApiClient().getChainData('AAPL', undefined, 'ALPACA', '2026-12-18');
    expect(res.success).toBe(true);
    expect(res.rows.map((r) => r.strike)).toEqual([200]);
    expect(res.rows[0]!.call).toMatchObject({ bid: 0, iv: null, delta: null, openInterest: null });
    expect(res.rejectedContracts).toBe(5);
    expect(res.coverage?.status).toBe('COMPLETE'); // la cobertura recibida no se altera
  });
  it('lista vacía es éxito vacío; sin lista, sin fuente, fuente de demostración o proveedor contradictorio no es verificable', async () => {
    respond(ok([]));
    expect(await new ApiClient().getChainData('AAPL', undefined, 'ALPACA')).toMatchObject({ success: true, rows: [] });
    for (const [body, code] of [[ok(undefined as never, { data: null }), 'ENVELOPE'], [ok([row(200)], { source: '' }), 'SOURCE_MISSING'],
      [ok([row(200)], { source: 'BENCHMARK_MODEL' }), 'DEMO_SOURCE'], [ok([row(200)], { provider: 'YAHOO_FINANCE' }), 'PROVIDER_MISMATCH']] as const) {
      respond(body);
      expect(await new ApiClient().getChainData('AAPL', undefined, 'ALPACA')).toMatchObject({ success: false, rows: [], localRejection: code });
    }
  });
  it('transporta el origen del calendario y el calendario educativo sin mezclarlos', async () => {
    respond(ok([row(200)], { expirations: ['2026-12-18', 'no-fecha'], expirationsSource: 'PROVIDER_PUBLISHED', educationalCalendar: ['2026-12-25'] }));
    expect(await new ApiClient().getChainData('AAPL', undefined, 'ALPACA')).toMatchObject({ expirations: ['2026-12-18'], expirationsSource: 'PROVIDER_PUBLISHED', educationalCalendar: ['2026-12-25'] });
  });
  it('fallo con cuota: conserva motivo y retryAt; error de red sin fuente inventada', async () => {
    respond({ status: 'error', error: { message: 'bloqueado', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', provider: 'ALPACA', retryAt: CAP } }, 503);
    expect(await new ApiClient().getChainData('AAPL', undefined, 'ALPACA')).toMatchObject({ success: false, source: '', reasonCode: 'PROVIDER_QUOTA_EXHAUSTED', retryAt: CAP });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin red'); }));
    expect(await new ApiClient().getChainData('AAPL', undefined, 'ALPACA')).toMatchObject({ success: false, source: '', error: 'sin red' });
  });
});
