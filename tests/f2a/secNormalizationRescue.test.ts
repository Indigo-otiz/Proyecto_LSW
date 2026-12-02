import { describe, expect, it, vi } from 'vitest';
import { SecEdgarAdapter, checkPresentedBalanceSheetDebt } from '../../projects/rest-api/options_api/src/services/f2a/secEdgarAdapter.js';
import { FinnhubAdapter } from '../../projects/rest-api/options_api/src/services/f2a/finnhubAdapter.js';

// SIXSEVEN_RESCUE_SEC_TESTS_V1 — SYNTHETIC facts. No network, account, order or live data.
const END = '2026-09-30';
const REPORT = { accn: '0000320193-26-000001', filed: '2026-10-30', form: '10-Q' };
const fact = (val: number, start?: string, end = END) => ({ val, end, ...(start ? { start } : {}), accn: REPORT.accn, filed: REPORT.filed, form: REPORT.form });
function facts(): Record<string, any> {
  return {
    EarningsPerShareDiluted: { units: { 'USD/shares': [fact(2, '2026-07-01')] } },
    RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [fact(100, '2026-07-01'), fact(80, '2025-07-01', '2025-09-30')] } },
    OperatingIncomeLoss: { units: { USD: [fact(20, '2026-07-01')] } },
    AssetsCurrent: { units: { USD: [fact(200)] } },
    LiabilitiesCurrent: { units: { USD: [fact(100)] } },
    InventoryNet: { units: { USD: [fact(10)] } },
    StockholdersEquity: { units: { USD: [fact(100)] } },
    DebtCurrent: { units: { USD: [fact(20)] } },
    LongTermDebtNoncurrent: { units: { USD: [fact(30)] } },
  };
}
const read = (raw: Record<string, any>) => new SecEdgarAdapter().extractMetrics(raw, END, REPORT);
describe('SEC normalización estricta — fixtures sintéticos sin red', () => {
  it('usa mismo filing/período/USD, EPS USD/shares y YoY comparable', () => {
    expect(read(facts())).toEqual({ eps: 2, revenueGrowthYoY: 0.25, operatingMargin: 0.2, currentRatio: 2, quickRatio: 1.9, debtToEquity: 0.5, peRatio: null });
  });
  it('no usa moneda alternativa como USD ni EPS en USD', () => {
    const f = facts(); f.EarningsPerShareDiluted.units = { USD: [fact(2, '2026-07-01')] };
    f.AssetsCurrent.units = { EUR: [fact(200)] };
    expect(read(f)).toMatchObject({ eps: null, currentRatio: null, quickRatio: null });
  });
  it('no convierte crecimiento trimestral inmediato en YoY', () => {
    const f = facts(); f.RevenueFromContractWithCustomerExcludingAssessedTax.units.USD = [fact(100, '2026-07-01'), fact(80, '2026-04-01', '2026-06-30')];
    expect(read(f).revenueGrowthYoY).toBeNull();
  });
  it('no mezcla operating income YTD y revenue trimestral', () => {
    const f = facts(); f.OperatingIncomeLoss.units.USD[0].start = '2026-01-01';
    expect(read(f).operatingMargin).toBeNull();
  });
  it('ausencia de inventario no equivale a inventario cero', () => {
    const f = facts(); delete f.InventoryNet;
    expect(read(f)).toMatchObject({ currentRatio: 2, quickRatio: null });
  });
  it('total liabilities y deuda bruta no sustituyen total debt; componentes ausentes no son cero', () => {
    const f = facts(); delete f.DebtCurrent;
    f.Liabilities = { units: { USD: [fact(999)] } };
    f.DebtInstrumentCarryingAmount = { units: { USD: [fact(50)] } };
    expect(read(f).debtToEquity).toBeNull();
  });
  it('acepta un agregado total publicado, sin añadir componentes dos veces', () => {
    const f = facts(); f.DebtLongtermAndShorttermCombinedAmount = { units: { USD: [fact(75)] } };
    expect(read(f).debtToEquity).toBe(0.75);
  });
  it('suma comercial paper y los vencimientos corrientes y no corrientes explícitos', () => {
    const f = facts(); delete f.DebtCurrent;
    f.LongTermDebtCurrent = { units: { USD: [fact(15)] } };
    f.CommercialPaper = { units: { USD: [fact(5)] } };
    expect(read(f).debtToEquity).toBe(0.5);
    delete f.CommercialPaper;
    expect(read(f).debtToEquity).toBeNull();
  });
  it('no refresca datos de otro accession con publicación reciente', () => {
    const f = facts(); f.OperatingIncomeLoss.units.USD[0].accn = '0000320193-26-000002';
    expect(read(f).operatingMargin).toBeNull();
  });
  it('rechaza duplicados contradictorios del mismo concepto/período/filing', () => {
    const f = facts(); f.AssetsCurrent.units.USD.push(fact(201));
    expect(read(f).currentRatio).toBeNull();
  });
  it('sin identidad del filing no selecciona hechos por posición en array', () => {
    expect(new SecEdgarAdapter().extractMetrics(facts(), END).eps).toBeNull();
  });
  it('un concepto de ingresos obsoleto no sustituye el período actual de otro alias válido', () => {
    const f = facts(); f.Revenues = { units: { USD: [fact(1234, '2025-07-01', '2025-09-30')] } };
    expect(read(f).operatingMargin).toBe(0.2);
  });
  it('publica aceptación real y no sustituye frescura con la hora de consulta', async () => {
    const now = new Date('2026-11-17T12:00:00Z');
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('submissions')
      ? { filings: { recent: { form: ['10-Q'], filingDate: [REPORT.filed], reportDate: [END], accessionNumber: [REPORT.accn], acceptanceDateTime: ['2026-10-30T21:00:00Z'] } } }
      : { facts: { 'us-gaap': facts() } }), { status: 200 }));
    const adapter = new SecEdgarAdapter({ contact: 'compliance@unit-test.org', operatorAuthorized: true, fetcher, clock: () => now });
    adapter.setCikForTesting('AAPL', '0000320193');
    const out = await adapter.getFundamentalMetrics('AAPL');
    expect(out.ok).toBe(true);
    expect(out.data).toMatchObject({ observedAt: now.toISOString(), publishedAt: '2026-10-30T21:00:00.000Z', metricBasis: 'REPORTED_PERIOD_NOT_TTM', filing: { accessionNumber: REPORT.accn, publishedAtBasis: 'ACCEPTANCE_TIMESTAMP' } });
  });
  it('una enmienda /A posterior del mismo período no sustituye al 10-Q original', async () => {
    const AMEND = '0000320193-26-000003';
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('submissions')
      ? { filings: { recent: { form: ['10-Q/A', '10-Q'], filingDate: ['2026-11-10', REPORT.filed], reportDate: [END, END], accessionNumber: [AMEND, REPORT.accn], acceptanceDateTime: ['2026-11-10T21:00:00Z', '2026-10-30T21:00:00Z'] } } }
      : { facts: { 'us-gaap': facts() } }), { status: 200 }));
    const adapter = new SecEdgarAdapter({ contact: 'compliance@unit-test.org', operatorAuthorized: true, fetcher, clock: () => new Date('2026-11-17T12:00:00Z') });
    adapter.setCikForTesting('AAPL', '0000320193');
    const out = await adapter.getFundamentalMetrics('AAPL');
    expect(out.ok).toBe(true);
    expect(out.data).toMatchObject({ filing: { accessionNumber: REPORT.accn, form: '10-Q' }, metrics: { eps: 2 } });
  });
});

// SIXSEVEN_RESCUE_PRESENTED_DEBT_V1 — synthetic iXBRL, no network.
const ctx = (id: string, instant: string, dim = false) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="x">1</xbrli:identifier>${dim ? '<xbrli:segment><xbrldi:explicitMember dimension="d">m</xbrldi:explicitMember></xbrli:segment>' : ''}</xbrli:entity><xbrli:period><xbrli:instant>${instant}</xbrli:instant></xbrli:period></xbrli:context>`;
const nf = (name: string, value: string, ref = 'C1', extra = '') => `<td><ix:nonFraction name="${name}" contextRef="${ref}" unitRef="U" decimals="-6" scale="6" format="ixt:num-dot-decimal"${extra}>${value}</ix:nonFraction></td>`;
const sheet = (rows: string[]) => `<table>${rows.map(r => `<tr>${r}</tr>`).join('')}</table>`;
const baseRows = () => [nf('us-gaap:LiabilitiesCurrent', '150'), nf('us-gaap:LongTermDebtCurrent', '15'), nf('us-gaap:LongTermDebtNoncurrent', '30'),
  nf('us-gaap:Liabilities', '300'), nf('us-gaap:StockholdersEquity', '100')];
const doc = (tables: string[]) => `<html>${ctx('C1', END)}${ctx('C2', END, true)}${tables.join('')}</html>`;
describe('SEC deuda presentada en balance — iXBRL sintético sin red', () => {
  it('certifica LTD corriente + no corriente si el balance único no presenta deuda corta', () => {
    const out = checkPresentedBalanceSheetDebt(doc([sheet(baseRows())]), END);
    expect(out).toMatchObject({ ok: true, value: { currentLongTermDebt: 15e6, noncurrentLongTermDebt: 30e6 } });
  });
  it('bloquea si el balance presenta papel comercial, deuda corta us-gaap o una extensión de deuda', () => {
    for (const extra of [nf('us-gaap:CommercialPaper', '0'), nf('us-gaap:ShortTermBorrowings', '5'), nf('abc:RevolvingCreditFacilityBorrowings', '5')])
      expect(checkPresentedBalanceSheetDebt(doc([sheet([...baseRows(), extra])]), END)).toMatchObject({ ok: false, reason: 'SHORT_TERM_DEBT_LINE_PRESENT' });
  });
  it('no elige entre dos tablas de balance, ni usa contextos dimensionales o de otro período', () => {
    expect(checkPresentedBalanceSheetDebt(doc([sheet(baseRows()), sheet(baseRows())]), END)).toMatchObject({ ok: false, reason: 'NO_UNIQUE_BALANCE_SHEET' });
    const dimensional = baseRows().map(r => r.replace(/LongTermDebt(Current|Noncurrent)" contextRef="C1"/, 'LongTermDebt$1" contextRef="C2"'));
    expect(checkPresentedBalanceSheetDebt(doc([sheet(dimensional)]), END)).toMatchObject({ ok: false, reason: 'DEBT_LINES_MISSING' });
    expect(checkPresentedBalanceSheetDebt(doc([sheet(baseRows())]), '2025-09-30')).toMatchObject({ ok: false });
  });
  it('un valor ilegible no se convierte en cero ni en deuda certificada', () => {
    const rows = baseRows(); rows[1] = nf('us-gaap:LongTermDebtCurrent', 'n/a');
    expect(checkPresentedBalanceSheetDebt(doc([sheet(rows)]), END)).toMatchObject({ ok: false, reason: 'UNPARSEABLE_VALUE' });
  });
  it('extractMetrics usa la deuda presentada solo con el mismo accession/período y valores idénticos', () => {
    const f = facts(); delete f.DebtCurrent;
    f.LongTermDebtCurrent = { units: { USD: [fact(15)] } };
    const presented = { accn: REPORT.accn, periodEnd: END, currentLongTermDebt: 15, noncurrentLongTermDebt: 30, tableConcepts: [] };
    const adapter = new SecEdgarAdapter();
    expect(adapter.extractMetrics(f, END, REPORT).debtToEquity).toBeNull();
    expect(adapter.extractMetrics(f, END, REPORT, presented).debtToEquity).toBe(0.45);
    expect(adapter.extractMetrics(f, END, REPORT, { ...presented, accn: '0000320193-26-000009' }).debtToEquity).toBeNull();
    expect(adapter.extractMetrics(f, END, REPORT, { ...presented, noncurrentLongTermDebt: 31 }).debtToEquity).toBeNull();
    f.ShortTermBorrowings = { units: { USD: [fact(1), fact(2)] } }; // contradictory, still blocks the presented path
    expect(adapter.extractMetrics(f, END, REPORT, presented).debtToEquity).toBeNull();
  });
  it('getFundamentalMetrics descarga el documento primario solo si falta D/E y declara la base', async () => {
    const f = facts(); delete f.DebtCurrent; f.LongTermDebtCurrent = { units: { USD: [fact(15e6)] } };
    f.LongTermDebtNoncurrent = { units: { USD: [fact(30e6)] } }; f.StockholdersEquity = { units: { USD: [fact(100e6)] } };
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => { urls.push(url); return url.endsWith('.htm')
      ? new Response(doc([sheet(baseRows())]), { status: 200 })
      : new Response(JSON.stringify(url.includes('submissions')
        ? { filings: { recent: { form: ['10-Q'], filingDate: [REPORT.filed], reportDate: [END], accessionNumber: [REPORT.accn], acceptanceDateTime: ['2026-10-30T21:00:00Z'], primaryDocument: ['abc-20260930.htm'] } } }
        : { facts: { 'us-gaap': f } }), { status: 200 }); });
    const adapter = new SecEdgarAdapter({ contact: 'compliance@unit-test.org', operatorAuthorized: true, fetcher, clock: () => new Date('2026-11-17T12:00:00Z') });
    adapter.setCikForTesting('AAPL', '0000320193');
    const out = await adapter.getFundamentalMetrics('AAPL');
    expect(out.ok).toBe(true);
    expect(out.data).toMatchObject({ debtBasis: 'BALANCE_SHEET_PRESENTED_LTD_CURRENT_PLUS_NONCURRENT', metrics: { debtToEquity: 0.45 } });
    expect(urls.filter(u => u.endsWith('.htm'))).toEqual(['https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/abc-20260930.htm']);
  });
});

describe('Finnhub noticias — la fecha ausente no se recaptura', () => {
  it('descarta observaciones sin fecha o no finitas y conserva la fecha válida publicada', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify([
      { id: 1, headline: 'Missing date' },
      { id: 2, headline: 'Out of range date', datetime: 1e20 },
      { id: 3, headline: 'Valid reported date', datetime: 1794409200 },
    ]), { status: 200 }));
    const adapter = new FinnhubAdapter({ fetcher, clock: () => new Date('2026-11-17T12:00:00Z') });
    const out = await adapter.getCompanyNews('AAPL', 'SYNTHETIC_KEY', '2026-11-01', '2026-11-17');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.data).toHaveLength(1);
    expect(out.data[0]).toMatchObject({ id: '3', publishedAt: new Date(1794409200 * 1000).toISOString() });
  });
});
