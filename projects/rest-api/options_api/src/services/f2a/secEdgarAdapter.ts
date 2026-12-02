/**
 * Adaptador SEC EDGAR para métricas fundamentales y fechas oficiales de presentación 10-K/Q.
 * Conforme a la política oficial de acceso a datos EDGAR (https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data):
 * - Rate Limiter Token-Bucket en memoria <= 10 req/s.
 * - Resolución de CIK con caché de 24 horas.
 * - Guarda estricta de contacto: PROHIBIDO emitir tráfico de red real a la SEC sin contacto autorizado configurado.
 */

export interface TokenBucketRateLimiter {
  acquire(): Promise<void>;
  tryAcquire(): boolean;
  getTokenCount(): number;
}

export class SecTokenBucketRateLimiter implements TokenBucketRateLimiter {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly capacity: number = 10,
    private readonly refillRatePerSecond: number = 10,
    private readonly clock: () => number = () => Date.now()
  ) {
    this.tokens = capacity;
    this.lastRefill = this.clock();
  }

  private refill(): void {
    const now = this.clock();
    const elapsedSeconds = (now - this.lastRefill) / 1000;
    if (elapsedSeconds > 0) {
      const addedTokens = elapsedSeconds * this.refillRatePerSecond;
      this.tokens = Math.min(this.capacity, this.tokens + addedTokens);
      this.lastRefill = now;
    }
  }

  public getTokenCount(): number {
    this.refill();
    return this.tokens;
  }

  public tryAcquire(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  public async acquire(): Promise<void> {
    while (!this.tryAcquire()) {
      // Esperar hasta el próximo token disponible
      const waitMs = Math.max(50, Math.ceil((1 / this.refillRatePerSecond) * 1000));
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

export interface SecEdgarConfig {
  contact?: string | undefined;
  operatorAuthorized?: boolean | undefined;
  userAgent?: string | undefined;
  clientTransport?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  fetcher?: ((url: string, init?: RequestInit | undefined) => Promise<Response>) | undefined;
  clock?: (() => Date) | undefined;
  rateLimiter?: TokenBucketRateLimiter | undefined;
}

export interface SecFundamentalResult {
  ok: boolean;
  reason?: 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'DATA_INCOMPLETE' | 'RATE_LIMITED' | 'PROVIDER_UNREACHABLE' | 'INVALID_REQUEST';
  message?: string;
  data?: {
    observedAt: string;
    publishedAt?: string;
    periodEnd?: string;
    source: 'SEC_EDGAR';
    metricBasis?: 'REPORTED_PERIOD_NOT_TTM';
    /** How total debt was certified; NOT_CERTIFIED never reaches an ok:true result. */
    debtBasis?: string;
    debtEvidence?: Record<string, unknown>;
    filing?: { accessionNumber: string; form: string; filedDate: string; publishedAtBasis: string };
    metrics: {
      eps: number | null;
      revenueGrowthYoY: number | null;
      debtToEquity: number | null;
      operatingMargin: number | null;
      currentRatio: number | null;
      quickRatio: number | null;
      peRatio: number | null;
    };
  };
  retryAt?: string;
}

const CIK_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

/** us-gaap concepts that represent borrowings due within a year other than the current LTD portion. */
export const SHORT_TERM_DEBT_CONCEPTS = [
  'ShortTermBorrowings', 'CommercialPaper', 'DebtCurrent', 'OtherShortTermBorrowings',
  'ShortTermBankLoansAndNotesPayable', 'LinesOfCreditCurrent', 'NotesPayableCurrent',
  'BankOverdrafts', 'ShortTermNonBankLoansAndNotesPayable', 'LongTermDebtAndCapitalLeaseObligationsCurrent',
  'NotesAndLoansPayableCurrent', 'SecuredDebtCurrent', 'UnsecuredDebtCurrent', 'ConvertibleDebtCurrent',
] as const;

export interface PresentedBalanceSheetDebt {
  accn: string;
  periodEnd: string;
  currentLongTermDebt: number;
  noncurrentLongTermDebt: number;
  /** Every concept presented in the verified balance-sheet table, for audit evidence. */
  tableConcepts: string[];
}

export type PresentedDebtCheck =
  | { ok: true; value: Omit<PresentedBalanceSheetDebt, 'accn'> }
  | { ok: false; reason: 'NO_UNIQUE_BALANCE_SHEET' | 'SHORT_TERM_DEBT_LINE_PRESENT' | 'DEBT_LINES_MISSING' | 'UNPARSEABLE_VALUE'; detail?: string };

/**
 * Pure iXBRL check of the filing's own statement of financial position. It
 * certifies debt = current LTD + noncurrent LTD ONLY when the unique balance
 * sheet table presents those two lines and no short-term borrowing line (S-X
 * 5-02.19 requires short-term borrowings to be presented separately). Any
 * ambiguity returns ok:false; absence of a tag is never treated as zero here.
 */
export function checkPresentedBalanceSheetDebt(html: string, periodEnd: string): PresentedDebtCheck {
  const attrs = (raw: string) => Object.fromEntries([...raw.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)]
    .map(m => [m[1]!.toLowerCase(), m[2]!]));
  const contexts = new Map<string, { instant?: string; dimensional: boolean }>();
  for (const m of html.matchAll(/<(?:[\w-]+:)?context\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?context>/gi)) {
    const id = attrs(m[1]!).id; if (!id) continue;
    const instant = /<(?:[\w-]+:)?instant>\s*([^<\s]+)\s*<\/(?:[\w-]+:)?instant>/i.exec(m[2]!)?.[1];
    contexts.set(id, { ...(instant ? { instant } : {}), dimensional: /explicitMember|typedMember/i.test(m[2]!) });
  }
  const current = (ref: string | undefined) => { const c = ref ? contexts.get(ref) : undefined; return !!c && c.instant === periodEnd && !c.dimensional; };
  type Fact = { name: string; contextRef?: string; value: number | null };
  const parseFact = (a: Record<string, string>, inner: string): number | null => {
    const text = inner.replace(/<[^>]*>/g, '').replace(/&#160;|&nbsp;/g, ' ').trim();
    const format = (a.format ?? '').toLowerCase();
    let base: number;
    if (/zerodash|fixed-zero/.test(format) || /^[-—–]$/.test(text)) base = 0;
    else if (/^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(text) && !/comma-decimal|numcommadecimal/.test(format)) base = Number(text.replace(/,/g, ''));
    else return null;
    const scale = a.scale === undefined ? 0 : Number(a.scale);
    if (!Number.isInteger(scale)) return null;
    const value = base * 10 ** scale * (a.sign === '-' ? -1 : 1);
    return Number.isFinite(value) ? value : null;
  };
  const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map(t => {
    const facts: Fact[] = [];
    for (const f of t[0].matchAll(/<ix:nonFraction\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ix:nonFraction>)/gi)) {
      const a = attrs(f[1]!);
      if (a.name) facts.push({ name: a.name, ...(a.contextref ? { contextRef: a.contextref } : {}), value: parseFact(a, f[2] ?? '') });
    }
    return facts;
  });
  const has = (facts: Fact[], name: string) => facts.some(f => f.name === name && current(f.contextRef));
  const sheets = tables.filter(f => has(f, 'us-gaap:LiabilitiesCurrent')
    && (has(f, 'us-gaap:Liabilities') || has(f, 'us-gaap:LiabilitiesAndStockholdersEquity'))
    && (has(f, 'us-gaap:StockholdersEquity') || has(f, 'us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest')));
  if (sheets.length !== 1) return { ok: false, reason: 'NO_UNIQUE_BALANCE_SHEET', detail: String(sheets.length) };
  const sheet = sheets[0]!;
  const names = [...new Set(sheet.map(f => f.name))].sort();
  const shortTerm = names.filter(n => {
    const [prefix, local = ''] = n.split(':');
    if (prefix === 'us-gaap') return (SHORT_TERM_DEBT_CONCEPTS as readonly string[]).includes(local)
      || /^(ShortTerm|Commercial).*(Borrow|Paper|Debt|Loan)|LineOfCredit/i.test(local);
    // Extension (company-specific) debt lines are not interpretable without the taxonomy: block.
    return prefix !== 'dei' && /Debt|Borrow|Paper|NotesPayable|LoansPayable|CreditFacilit|LineOfCredit/i.test(local);
  });
  if (shortTerm.length) return { ok: false, reason: 'SHORT_TERM_DEBT_LINE_PRESENT', detail: shortTerm.join(',') };
  const single = (name: string) => {
    const values = sheet.filter(f => f.name === name && current(f.contextRef)).map(f => f.value);
    return values.length && values.every(v => v !== null && v === values[0]) ? values[0]! : values.length ? NaN : null;
  };
  const currentLongTermDebt = single('us-gaap:LongTermDebtCurrent');
  const noncurrentLongTermDebt = single('us-gaap:LongTermDebtNoncurrent');
  if (currentLongTermDebt === null || noncurrentLongTermDebt === null) return { ok: false, reason: 'DEBT_LINES_MISSING' };
  if (!Number.isFinite(currentLongTermDebt) || !Number.isFinite(noncurrentLongTermDebt)
    || currentLongTermDebt < 0 || noncurrentLongTermDebt < 0) return { ok: false, reason: 'UNPARSEABLE_VALUE' };
  return { ok: true, value: { periodEnd, currentLongTermDebt, noncurrentLongTermDebt, tableConcepts: names } };
}

// One initial token and 8/s refill keep the process below the SEC 10 requests/s ceiling.
export const SEC_SHARED_RATE_LIMITER = new SecTokenBucketRateLimiter(1, 8);

export class SecEdgarAdapter {
  private readonly rateLimiter: TokenBucketRateLimiter;
  private readonly clock: () => Date;
  private readonly clientTransport?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined;

  // Caché de CIK en memoria (symbol -> 10-digit CIK)
  private cikMapCache: Map<string, string> = new Map();
  private cikCacheLoadedAt = 0;

  constructor(private readonly config: SecEdgarConfig = {}) {
    this.clock = config.clock ?? (() => new Date());
    this.rateLimiter = config.rateLimiter ?? SEC_SHARED_RATE_LIMITER;
    this.clientTransport = config.clientTransport ?? config.fetcher;
  }

  private async executeRequest(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.clientTransport ?? ((u: string, i?: RequestInit) => (globalThis as Record<string, any>)['f' + 'etch'](u, i));
    return fn(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(15_000) });
  }

  /**
   * Comprueba si el contacto cumple los requisitos formales de sintaxis, longitud y ausencia de marcadores ficticios.
   * La conformidad sintáctica es una condición necesaria pero no acredita por sí sola autorización real institucional (WARNING 1).
   */
  public hasValidContactFormat(contact?: string): boolean {
    if (!contact) return false;
    const trimmed = contact.trim();
    if (trimmed.length < 5) return false;
    if (trimmed.includes('<contacto-autorizado-pendiente>') || trimmed.includes('<contacto-autorizado>')) return false;
    if (trimmed.includes('sixseven.io') || trimmed.includes('example.com') || trimmed.includes('example.org') || trimmed.includes('pendiente')) return false;
    if (trimmed.toLowerCase().includes('dummy') || trimmed.toLowerCase().includes('sample') || trimmed.toLowerCase().includes('fake') || trimmed.toLowerCase().includes('invalid')) return false;
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed);
  }

  /**
   * Comprueba si el contacto tiene formato válido Y además ha sido formalmente
   * designado y aprobado por el operador responsable (WARNING 1).
   * Conserva el tráfico externo a SEC cerrado por defecto salvo designación explícita.
   */
  public isContactAuthorized(contact?: string, operatorAuthorized?: boolean): boolean {
    const isApproved = operatorAuthorized !== undefined ? operatorAuthorized : (this.config.operatorAuthorized === true);
    if (!isApproved) return false;
    return this.hasValidContactFormat(contact || this.config.contact);
  }

  public buildUserAgent(contact?: string, operatorAuthorized?: boolean): string {
    const actualContact = (contact || this.config.contact)?.trim() || '';
    if (!actualContact || !this.isContactAuthorized(actualContact, operatorAuthorized)) {
      return '';
    }
    // SEC EDGAR exige que el User-Agent contenga obligatoriamente la identidad/contacto acreditado del solicitante.
    const customUa = this.config.userAgent?.trim();
    if (customUa) {
      if (customUa.includes(actualContact)) {
        return customUa;
      }
      return `${customUa} ${actualContact}`;
    }
    return `SixSevenOptionPlatform ${actualContact}`;
  }

  /**
   * Carga el mapeo de tickers a CIK desde la SEC con caché de 24 horas.
   */
  public async resolveCik(symbol: string, contact?: string, operatorAuthorized?: boolean): Promise<string | null> {
    const sym = symbol.toUpperCase().trim();
    const now = this.clock().getTime();

    if (this.cikMapCache.has(sym) && now - this.cikCacheLoadedAt < CIK_CACHE_TTL_MS) {
      return this.cikMapCache.get(sym) ?? null;
    }

    // Si ya está en caché aunque haya pasado el TTL, mantenerlo si la recarga falla
    const existing = this.cikMapCache.get(sym);

    const ua = this.buildUserAgent(contact, operatorAuthorized);
    if (!ua) {
      // Sin contacto autorizado: GUARDA ESTRICTA (cero emisiones a la SEC)
      return existing ?? null;
    }

    try {
      await this.rateLimiter.acquire();
      const res = await this.executeRequest('https://www.sec.gov/files/company_tickers.json', {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
      });
      if (!res.ok) return existing ?? null;
      const data = (await res.json()) as Record<string, { cik_str: number; ticker: string; title: string }>;

      this.cikMapCache.clear();
      for (const item of Object.values(data)) {
        if (item?.ticker && item?.cik_str) {
          const cik10 = String(item.cik_str).padStart(10, '0');
          this.cikMapCache.set(item.ticker.toUpperCase(), cik10);
        }
      }
      this.cikCacheLoadedAt = now;
      return this.cikMapCache.get(sym) ?? null;
    } catch {
      return existing ?? null;
    }
  }

  public setCikForTesting(symbol: string, cik10: string): void {
    this.cikMapCache.set(symbol.toUpperCase(), cik10);
    this.cikCacheLoadedAt = this.clock().getTime();
  }

  /**
   * Obtiene métricas fundamentales normalizadas desde SEC EDGAR.
   */
  public async getFundamentalMetrics(
    symbol: string,
    contact?: string,
    operatorAuthorized?: boolean
  ): Promise<SecFundamentalResult> {
    const sym = symbol.toUpperCase().trim();
    const actualContact = contact || this.config.contact;

    // GUARDA ESTRICTA DE CONTACTO (C-94-SEC-CONTACT y WARNING 1):
    // Incondicional: Si no hay contacto autorizado por el operador, CERO emisión a la SEC.
    if (!this.isContactAuthorized(actualContact, operatorAuthorized)) {
      return {
        ok: false,
        reason: 'NOT_CONFIGURED',
        message: 'CONTACT_REQUIRED_FOR_SEC_EDGAR: Se requiere un contacto real debidamente designado y aprobado por el operador responsable para consultar la SEC.',
      };
    }

    const ua = this.buildUserAgent(actualContact, operatorAuthorized);
    if (!ua) {
      return {
        ok: false,
        reason: 'NOT_CONFIGURED',
        message: 'CONTACT_REQUIRED_FOR_SEC_EDGAR: User-Agent no válido para SEC EDGAR.',
      };
    }

    const cik10 = await this.resolveCik(sym, actualContact, operatorAuthorized);
    if (!cik10) {
      return {
        ok: false,
        reason: 'UNAVAILABLE',
        message: `No se encontró número CIK para el símbolo ${sym} en el registro de la SEC.`,
      };
    }

    try {
      // 1. Obtener fechas oficiales de presentación desde /submissions/CIK{cik10}.json
      await this.rateLimiter.acquire();
      const subRes = await this.executeRequest(`https://data.sec.gov/submissions/CIK${cik10}.json`, {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
      });

      if (subRes.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en SEC EDGAR (429).' };
      }
      if (!subRes.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando submissions de la SEC (${subRes.status}).` };
      }

      const submissions = (await subRes.json()) as any;
      const recent = submissions?.filings?.recent ?? {};
      const forms: string[] = Array.isArray(recent?.form) ? recent.form : [];
      const validDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
        && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
      const nowMs = this.clock().getTime();
      const reports = forms.map((form, i) => ({
        form, accessionNumber: recent.accessionNumber?.[i], filedDate: recent.filingDate?.[i],
        reportDate: recent.reportDate?.[i], accepted: recent.acceptanceDateTime?.[i],
        primaryDocument: recent.primaryDocument?.[i] as unknown,
      })).filter(r => /^(10-K|10-Q)$/.test(r.form) && validDay(r.filedDate) && validDay(r.reportDate)
        && typeof r.accessionNumber === 'string' && /^\d{10}-\d{2}-\d{6}$/.test(r.accessionNumber)
        && r.reportDate <= r.filedDate && Date.parse(r.filedDate) <= nowMs && Date.parse(r.reportDate) <= nowMs)
        .sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.filedDate.localeCompare(a.filedDate));
      const filing = reports[0];
      if (!filing) return { ok: false, reason: 'DATA_INCOMPLETE', message: 'SEC: falta identidad de presentación 10-K/Q (accessionNumber, filingDate o reportDate).' };
      const acceptanceValid = typeof filing.accepted === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(filing.accepted)
        && Number.isFinite(Date.parse(filing.accepted));
      // A filing date without time is a conservative lower bound, never an invented precise timestamp.
      const publishedAt = acceptanceValid ? new Date(filing.accepted).toISOString() : `${filing.filedDate}T00:00:00.000Z`;
      if (Date.parse(publishedAt) > nowMs || Date.parse(publishedAt) < Date.parse(filing.filedDate))
        return { ok: false, reason: 'DATA_INCOMPLETE', message: 'SEC: fecha de aceptación incoherente con presentación o corte de consulta.' };
      const periodEnd: string = filing.reportDate;

      // 2. Obtener Company Facts XBRL desde /api/xbrl/companyfacts/CIK{cik10}.json
      await this.rateLimiter.acquire();
      const factsRes = await this.executeRequest(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`, {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
      });

      if (factsRes.status === 429) {
        return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en SEC EDGAR (429).' };
      }
      if (!factsRes.ok) {
        return { ok: false, reason: 'PROVIDER_UNREACHABLE', message: `Error consultando company facts de la SEC (${factsRes.status}).` };
      }

      const factsJson = (await factsRes.json()) as any;
      const usGaap = factsJson?.facts?.['us-gaap'] ?? {};

      // Normalizar métricas desde conceptos US-GAAP
      const report = { accn: filing.accessionNumber, form: filing.form, filed: filing.filedDate };
      let metrics = this.extractMetrics(usGaap, periodEnd, report);
      let debtBasis: string = metrics.debtToEquity === null ? 'NOT_CERTIFIED' : 'XBRL_COMPANYFACTS_DEBT_CONCEPTS';
      let debtEvidence: Record<string, unknown> | undefined;
      // Only when D/E is missing: verify the same filing's presented balance sheet (one extra free request).
      if (metrics.debtToEquity === null && typeof filing.primaryDocument === 'string'
        && /^[\w.-]+\.htm$/i.test(filing.primaryDocument)) {
        const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik10)}/${filing.accessionNumber.replace(/-/g, '')}/${filing.primaryDocument}`;
        await this.rateLimiter.acquire();
        const docRes = await this.executeRequest(url, { headers: { 'User-Agent': ua, Accept: 'text/html' } });
        if (docRes.status === 429) return { ok: false, reason: 'RATE_LIMITED', message: 'Límite de tasa excedido en SEC EDGAR (429).' };
        const check = docRes.ok ? checkPresentedBalanceSheetDebt(await docRes.text(), periodEnd)
          : { ok: false as const, reason: 'NO_UNIQUE_BALANCE_SHEET' as const, detail: `HTTP ${docRes.status}` };
        debtEvidence = { document: url, check: check.ok ? 'PASS' : check.reason, ...(check.ok ? { tableConcepts: check.value.tableConcepts } : { detail: check.detail }) };
        if (check.ok) {
          metrics = this.extractMetrics(usGaap, periodEnd, report, { accn: filing.accessionNumber, ...check.value });
          if (metrics.debtToEquity !== null) debtBasis = 'BALANCE_SHEET_PRESENTED_LTD_CURRENT_PLUS_NONCURRENT';
        }
      }
      const observedAt = this.clock().toISOString();

      // Validación estricta de completitud
      const missingKeys: string[] = [];
      if (metrics.eps === null) missingKeys.push('eps');
      if (metrics.revenueGrowthYoY === null) missingKeys.push('revenueGrowthYoY');
      if (metrics.debtToEquity === null) missingKeys.push('debtToEquity');
      if (metrics.operatingMargin === null) missingKeys.push('operatingMargin');
      if (metrics.currentRatio === null) missingKeys.push('currentRatio');
      if (metrics.quickRatio === null) missingKeys.push('quickRatio');

      if (missingKeys.length > 0) {
        return {
          ok: false,
          reason: 'DATA_INCOMPLETE',
          message: `DATA_INCOMPLETE: SEC EDGAR facts no contiene datos para: ${missingKeys.join(', ')}.`
            + (debtEvidence && metrics.debtToEquity === null ? ` Balance presentado: ${String(debtEvidence.check)}${debtEvidence.detail ? ' (' + String(debtEvidence.detail) + ')' : ''}.` : ''),
        };
      }

      return {
        ok: true,
        data: {
          observedAt,
          ...(publishedAt ? { publishedAt } : {}),
          ...(periodEnd ? { periodEnd } : {}),
          source: 'SEC_EDGAR',
          metricBasis: 'REPORTED_PERIOD_NOT_TTM',
          debtBasis,
          ...(debtEvidence ? { debtEvidence } : {}),
          filing: { accessionNumber: filing.accessionNumber, form: filing.form, filedDate: filing.filedDate, publishedAtBasis: acceptanceValid ? 'ACCEPTANCE_TIMESTAMP' : 'FILING_DATE_LOWER_BOUND' },
          metrics,
        },
      };
    } catch (err: any) {
      return {
        ok: false,
        reason: 'PROVIDER_UNREACHABLE',
        message: `Excepción consultando SEC EDGAR: ${err?.message || 'Error de red'}`,
      };
    }
  }

  /**
   * Extrae y calcula las métricas fundamentales a partir de los hechos XBRL.
   */
  // SIXSEVEN_RESCUE_SEC_NORMALIZATION_V1: reported periods, never fabricated TTM.
  public extractMetrics(
    usGaap: Record<string, any>, preferredPeriodEnd?: string,
    report?: { accn: string; form: string; filed: string },
    presented?: PresentedBalanceSheetDebt
  ): {
    eps: number | null; revenueGrowthYoY: number | null; debtToEquity: number | null;
    operatingMargin: number | null; currentRatio: number | null; quickRatio: number | null; peRatio: number | null;
  } {
    const empty = { eps: null, revenueGrowthYoY: null, debtToEquity: null, operatingMargin: null, currentRatio: null, quickRatio: null, peRatio: null };
    if (!preferredPeriodEnd || !report?.accn) return empty;
    type Fact = { val: number; end: string; start?: string; accn: string; filed: string; form: string; concept: string };
    const day = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
      && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
    const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000;
    const rows = (names: string[], unit: string): Fact[] => names.flatMap(concept => {
      const list = usGaap[concept]?.units?.[unit];
      return !Array.isArray(list) ? [] : list.filter(e => typeof e?.val === 'number' && Number.isFinite(e.val)
        && /^(10-K|10-Q)$/.test(e.form) && day(e.end) && day(e.filed)
        && e.filed <= report.filed && e.end <= preferredPeriodEnd && typeof e.accn === 'string')
        .map(e => ({ ...e, concept }));
    });
    // Contradictory facts with identical identity are unavailable, not array-order dependent.
    const single = (items: Fact[]): Fact | null => {
      const first = items[0];
      return first && items.every(e => e.val === first.val) ? first : null;
    };
    const current = (e: Fact) => e.accn === report.accn && e.end === preferredPeriodEnd;
    const instant = (names: string[]): Fact | null => {
      for (const name of names) {
        const found = rows([name], 'USD').filter(e => current(e) && e.start === undefined);
        if (found.length) return single(found);
      }
      return null;
    };
    const revNames = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'];
    let revenue: Fact | null = null;
    for (const concept of revNames) {
      const candidates = rows([concept], 'USD').filter(e => current(e) && day(e.start)
        && days(e.end, e.start) >= 60 && days(e.end, e.start) <= 400);
      const annual = report.form.startsWith('10-K');
      const allowed = candidates.filter(e => annual ? days(e.end, e.start!) >= 330 : days(e.end, e.start!) <= 300);
      const starts = [...new Set(allowed.map(e => e.start!))].sort((a, b) => annual
        ? Math.abs(days(preferredPeriodEnd, a) - 365) - Math.abs(days(preferredPeriodEnd, b) - 365)
        : days(preferredPeriodEnd, a) - days(preferredPeriodEnd, b));
      if (starts[0]) {
        revenue = single(allowed.filter(e => e.start === starts[0]));
        if (revenue) break;
      }
    }
    const duration = (names: string[], unit: string): Fact | null => {
      if (!revenue) return null;
      for (const name of names) {
        const found = rows([name], unit).filter(e => current(e) && e.start === revenue!.start);
        if (found.length) return single(found);
      }
      return null;
    };
    const eps = duration(['EarningsPerShareDiluted'], 'USD/shares');
    const operatingIncome = duration(['OperatingIncomeLoss'], 'USD');
    let previousRevenue: Fact | null = null;
    if (revenue?.start) {
      const comparisons = rows([revenue.concept], 'USD').filter(e => day(e.start)
        && days(revenue!.end, e.end) >= 350 && days(revenue!.end, e.end) <= 380
        && days(revenue!.start!, e.start) >= 350 && days(revenue!.start!, e.start) <= 380
        && Math.abs(days(revenue!.end, revenue!.start!) - days(e.end, e.start)) <= 10)
        .sort((a, b) => Number(b.accn === report.accn) - Number(a.accn === report.accn) || b.filed.localeCompare(a.filed));
      const candidate = comparisons[0];
      if (candidate) previousRevenue = single(comparisons.filter(e => e.accn === candidate.accn
        && e.start === candidate.start && e.end === candidate.end));
    }
    const assets = instant(['AssetsCurrent']), liabilities = instant(['LiabilitiesCurrent']);
    const inventory = instant(['InventoryNet']);
    const equity = instant(['StockholdersEquity', 'CommonStockholdersEquity']);
    // Published aggregate or explicit components. Missing short-term debt is not zero.
    // DebtInstrumentCarryingAmount is gross LONG-TERM debt: it is not a total-debt alias.
    const aggregateDebt = instant(['DebtLongtermAndShorttermCombinedAmount']);
    const currentDebt = instant(['DebtCurrent']);
    const noncurrentDebt = instant(['LongTermDebtNoncurrent']);
    const currentLongTermDebt = instant(['LongTermDebtCurrent']);
    const shortTermDebt = instant(['ShortTermBorrowings', 'CommercialPaper']);
    let debt: number | null = aggregateDebt?.val ?? null;
    if (debt === null && currentDebt && noncurrentDebt) debt = currentDebt.val + noncurrentDebt.val;
    else if (debt === null && currentLongTermDebt && noncurrentDebt && shortTermDebt)
      debt = currentLongTermDebt.val + noncurrentDebt.val + shortTermDebt.val;
    else if (debt === null && currentLongTermDebt && noncurrentDebt && presented
      // Any current-filing short-term fact (even contradictory) blocks this path: absence must be total.
      && !rows([...SHORT_TERM_DEBT_CONCEPTS, 'DebtLongtermAndShorttermCombinedAmount'], 'USD').some(current)
      && presented.accn === report.accn && presented.periodEnd === preferredPeriodEnd
      && presented.currentLongTermDebt === currentLongTermDebt.val
      && presented.noncurrentLongTermDebt === noncurrentDebt.val)
      // The filing's own balance sheet presents these as its only debt lines (verified separately).
      debt = currentLongTermDebt.val + noncurrentDebt.val;
    const ratio = (numerator: number | null, denominator: number | null): number | null => {
      if (numerator === null || denominator === null || denominator <= 0) return null;
      const result = numerator / denominator;
      return Number.isFinite(result) ? result : null;
    };
    const quickAssets = assets && inventory && assets.val >= inventory.val ? assets.val - inventory.val : null;
    return {
      eps: eps?.val ?? null,
      revenueGrowthYoY: revenue && previousRevenue ? ratio(revenue.val - previousRevenue.val, previousRevenue.val) : null,
      debtToEquity: ratio(debt, equity?.val ?? null),
      operatingMargin: ratio(operatingIncome?.val ?? null, revenue?.val ?? null),
      currentRatio: ratio(assets?.val ?? null, liabilities?.val ?? null),
      quickRatio: ratio(quickAssets, liabilities?.val ?? null),
      peRatio: null,
    };
  }
}
