import { describe, expect, it } from 'vitest';
import { evaluateFundamental } from '../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { evaluateInstitucional } from '../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { ACADEMIC_POLICY_C05 } from '../../../projects/packages/quant-core/src/cores/policies/academicC05.js';
import { fundamentalFixture } from './fundamental/fixtures.js';
import { institutionalFixture } from './institucional/fixtures.js';

// Política académica experimental C05 con DOBLES sintéticos: no valida los umbrales ni prueba proveedores reales.
const F = ACADEMIC_POLICY_C05.fundamental;
const I = ACADEMIC_POLICY_C05.institucional;
const DAY = 86_400;
const ev = (dto: { evidence: { metric: string; observedValue: unknown }[] }, metric: string) => dto.evidence.find((e) => e.metric === metric)?.observedValue;

describe('registro de la política académica', () => {
  it('declara aprobación académica experimental, no validación financiera ni autorización de trading; ID permanente pendiente', () => {
    expect(ACADEMIC_POLICY_C05).toMatchObject({ approvalKind: 'ACADEMIC_EXPERIMENTAL', notFinancialValidation: true, notTradingAuthorization: true, approvedOn: '2026-11-24', version: '1.2.0' });
    expect(ACADEMIC_POLICY_C05.approvalRef).toContain('pendiente');
    expect(ACADEMIC_POLICY_C05.limitations.join(' ')).toContain('P-1');
    expect(Object.isFrozen(ACADEMIC_POLICY_C05.fundamental)).toBe(true);
  });
  it('valores aprobados', () => {
    expect(F).toMatchObject({ maxDebtToEquity: 2, ccMaxDebtToEquity: 3, ccMinOperatingMargin: 0.12, minCurrentRatio: 1, minQuickRatio: 0.8, vetoCurrentRatio: 0.8, vetoQuickRatio: 0.5, ccLiquidityMinOperatingMargin: 0.15, maxObservationAgeSeconds: 10_368_000, freshnessBasis: 'SOURCE_DATES' });
    expect(I).toMatchObject({ maxPcrCsp: 1.3, maxPcrOi: 1.3, unusualVolumeThreshold: 2, minCallOiConcentrationFraction: 0.25, maxObservationAgeSeconds: 3600, freshnessBasis: 'SOURCE_DATES' });
  });

  // INS-11: el mínimo nuevo de la 1.2.0. La prueba fija su valor y su ESTATUS, no su corrección financiera.
  it('1.2.0 añade el mínimo de cobertura del historial de sesiones sin cambiar ningún umbral vigente', () => {
    expect(I.minVolumeHistoryCoverageFraction).toBe(0.4);
    // Simetría deliberada con los mínimos de cobertura de cadena, que ya valían 0,40 con el mismo estatus.
    expect(I.minOiCoverageFraction).toBe(0.4);
    expect(I.minVolumeCoverageFraction).toBe(0.4);
    // El identificador de ambas políticas sube a 1.2.0 aunque FUNDAMENTAL no cambie ningún parámetro.
    expect(I.id).toContain('@1.2.0');
    expect(F.id).toContain('@1.2.0');
    expect(ACADEMIC_POLICY_C05.approvalRef).toContain('1.2.0');
  });

  it('declara el mínimo nuevo como propuesto y NO calibrado, y la frescura limitada al horario regular', () => {
    const limitaciones = ACADEMIC_POLICY_C05.limitations.join(' ');
    expect(limitaciones).toContain('NO calibrado');
    expect(limitaciones).toContain('historial de sesiones');
    expect(limitaciones).toContain('SIN calendario de festivos');
    expect(Object.isFrozen(ACADEMIC_POLICY_C05.institucional)).toBe(true);
  });
});

describe('FUNDAMENTAL con la política académica', () => {
  // asOf 2026-11-07T12:00Z; publicación 18 días antes; obtención reciente.
  const fund = (over: { strategy?: 'CASH_SECURED_PUT' | 'COVERED_CALL'; metrics?: Record<string, unknown>; input?: Record<string, unknown> } = {}) =>
    evaluateFundamental(fundamentalFixture({
      policy: null, strategy: over.strategy ?? 'CASH_SECURED_PUT', ...(over.metrics ? { metrics: over.metrics } : {}),
      input: { observedAt: '2026-11-07T11:00:00.000Z', publishedAt: '2026-10-20T00:00:00.000Z', periodEnd: '2026-09-30', policy: { ...F }, ...over.input },
    }));
  const csp = (metrics: Record<string, unknown>) => fund({ metrics });
  const cc = (metrics: Record<string, unknown>) => fund({ strategy: 'COVERED_CALL', metrics });

  it('PASS con datos sanos (CSP y CC); la evidencia separa obtención, publicación y período', () => {
    for (const dto of [fund(), fund({ strategy: 'COVERED_CALL' })]) {
      expect(dto.status).toBe('PASS');
      expect(ev(dto, 'FND-01.publishedAt')).toBe('2026-10-20T00:00:00.000Z');
      expect(ev(dto, 'FND-01.periodEnd')).toBe('2026-09-30');
      expect(ev(dto, 'FND-01.freshnessBasis')).toBe('SOURCE_DATES');
      expect(String(ev(dto, 'FND-01.policyId'))).toContain('ACADEMIC-EXPERIMENTAL');
    }
  });

  it('D/E: frontera 2.0 (inclusiva) y excepción CC hasta 3.0 con margen ≥ 0.12 y EPS > 0; CSP sin excepciones', () => {
    expect(csp({ debtToEquity: 2.0 }).status).toBe('PASS');
    expect(csp({ debtToEquity: 2.0001 }).status).toBe('FAIL');
    expect(cc({ debtToEquity: 2.5, operatingMargin: 0.12 }).status).toBe('PASS');
    expect(cc({ debtToEquity: 3.0, operatingMargin: 0.12 }).status).toBe('PASS');
    expect(cc({ debtToEquity: 3.0001, operatingMargin: 0.2 }).status).toBe('FAIL');
    expect(cc({ debtToEquity: 2.5, operatingMargin: 0.1199 }).status).toBe('FAIL');
    expect(cc({ debtToEquity: 2.5, eps: 0 }).status).toBe('FAIL');
    expect(csp({ debtToEquity: 1e9 }).status).toBe('FAIL');
  });

  it('liquidez: zona 1, zona 2 (CSP FAIL; CC compensado con margen ≥ 0.15) y veto de zona 3 en ambas estrategias', () => {
    expect(csp({ currentRatio: 1.0, quickRatio: 0.8 }).status).toBe('PASS');
    expect(csp({ currentRatio: 0.9999, quickRatio: 1 }).status).toBe('FAIL');
    expect(cc({ currentRatio: 0.9999, quickRatio: 1, operatingMargin: 0.15 }).status).toBe('PASS');
    expect(cc({ currentRatio: 0.9999, quickRatio: 1, operatingMargin: 0.1499 }).status).toBe('FAIL');
    expect(csp({ currentRatio: 0.8, quickRatio: 0.5 }).status).toBe('FAIL'); // zona 2: las fronteras del veto no lo activan
    for (const strategy of [csp, cc]) {
      for (const m of [{ currentRatio: 0.7999 }, { quickRatio: 0.4999 }, { currentRatio: 0 }, { quickRatio: 0 }]) {
        const dto = strategy(m);
        expect(dto.status).toBe('FAIL');
        expect(dto.score).toBe(0);
        expect(ev(dto, 'FND-04.insolvencyVeto')).toBe('ACTIVE');
      }
    }
  });

  it('frescura: 120 días desde la PUBLICACIÓN (inclusivo, C05 1.1.0); la obtención reciente no la sustituye', () => {
    const at = (secondsBefore: number) => new Date(Date.parse('2026-11-07T12:00:00.000Z') - secondsBefore * 1000).toISOString();
    expect(fund({ input: { publishedAt: at(120 * DAY), observedAt: at(0) } }).status).toBe('PASS');
    const stale = fund({ input: { publishedAt: at(120 * DAY + 1), observedAt: at(0) } });
    expect(stale.status).toBe('UNAVAILABLE');
    expect(ev(stale, 'FND-01.issue.publishedAt')).toBe('STALE_DATA');
    const undated = fund({ input: { publishedAt: undefined } });
    expect(undated.status).toBe('UNAVAILABLE');
    expect(ev(undated, 'FND-01.issue.publishedAt')).toBe('MISSING_DATA');
    expect(ev(undated, 'FND-01.observedAt')).toBe('2026-11-07T11:00:00.000Z'); // obtención reciente, pero no prueba frescura
    expect(fund({ input: { publishedAt: '2026-11-07T11:30:00.000Z', observedAt: '2026-11-07T11:00:00.000Z' } }).status).toBe('UNAVAILABLE');
    expect(fund({ input: { publishedAt: '2026-11-08T00:00:00.000Z' } }).status).toBe('UNAVAILABLE');
  });

  it('FND-02 registra su propio FAIL aunque falte la publicación; el veredicto global sigue UNAVAILABLE; el veto se conserva', () => {
    const partial = fund({ metrics: { eps: -0.4, currentRatio: 0.5 }, input: { publishedAt: undefined } });
    expect(partial.status).toBe('UNAVAILABLE');
    expect(ev(partial, 'FND-02.outcome')).toBe('FAIL');
    expect(ev(partial, 'FND-04.insolvencyVeto')).toBe('ACTIVE');
    expect(partial.explanation).toContain('FND-02=FAIL');
    expect(partial.signal).toBe('NONE');
    const complete = csp({ eps: -0.4 });
    expect(complete.status).toBe('FAIL'); // con datos y política completos el FAIL sí es global
    expect(ev(complete, 'FND-02.outcome')).toBe('FAIL');
    expect(ev(csp({ operatingMargin: 0 }), 'FND-02.outcome')).toBe('FAIL');
  });

  it('política ausente o incompleta → UNAVAILABLE sin valores por defecto', () => {
    const none = evaluateFundamental(fundamentalFixture({ policy: null, input: { publishedAt: '2026-10-20T00:00:00.000Z' } }));
    expect(none.status).toBe('UNAVAILABLE');
    expect(ev(none, 'FND-02.outcome')).toBe('PASS');
    const { maxDebtToEquity: _m, ...partialPolicy } = F;
    expect(fund({ input: { policy: partialPolicy } }).status).toBe('UNAVAILABLE');
  });
});

describe('INSTITUCIONAL con la política académica', () => {
  const ASOF = '2026-11-09T22:00:00.000Z'; // lunes 17:00 ET: sesión cerrada
  const occ = (side: 'P' | 'C', strike: number) => `TEST261218${side}${String(strike * 1000).padStart(8, '0')}`;
  const inst = (over: { strategy?: 'CASH_SECURED_PUT' | 'COVERED_CALL'; market?: Record<string, unknown>; input?: Record<string, unknown>; volume?: number; asOf?: string } = {}) => {
    const strategy = over.strategy ?? 'CASH_SECURED_PUT';
    const strike = Number(over.market?.selectedStrike ?? 100);
    const asOf = over.asOf ?? ASOF;
    return evaluateInstitucional(institutionalFixture({
      policy: null, strategy, context: { asOf, evaluatedAt: asOf },
      market: { selectedStrike: 100, openInterestDate: '2026-11-06', quoteAsOf: '2026-11-09T21:30:00.000Z', ...over.market },
      input: {
        observedAt: asOf, policy: { ...I },
        contractVolume: { contractSymbol: occ(strategy === 'CASH_SECURED_PUT' ? 'P' : 'C', strike), avgDailyVolume20D: 100, sessionCount: 20, currentVolume: over.volume ?? 150, currentSessionDate: '2026-11-09' },
        ...over.input,
      },
    }));
  };

  it('PASS con CSP en Max Pain y PCR 0.9; la evidencia separa captura, cotización y fecha oficial del OI', () => {
    const dto = inst();
    expect(dto.status).toBe('PASS');
    expect(ev(dto, 'INS-01.quoteAsOf')).toBe('2026-11-09T21:30:00.000Z');
    expect(ev(dto, 'INS-01.openInterestDate')).toBe('2026-11-06');
    expect(ev(dto, 'INS-04.alert')).toBe('NORMAL');
    expect(ev(dto, 'INS-04.sessionStatus')).toBe('FINAL');
  });

  it('CSP: PCR de volumen ≤ 1.3 (inclusivo); strike sobre Max Pain incumple; denominador cero FAIL; volumen incompleto UNAVAILABLE', () => {
    expect(inst({ market: { putVolume: 13000, callVolume: 10000, currentTotalVolume: 23000 } }).status).toBe('PASS');
    expect(inst({ market: { putVolume: 13001, callVolume: 10000, currentTotalVolume: 23001 } }).status).toBe('FAIL');
    expect(inst({ market: { selectedStrike: 105 } }).status).toBe('FAIL');
    expect(inst({ market: { putVolume: 5, callVolume: 0, currentTotalVolume: 5 } }).status).toBe('FAIL');
    // Cobertura declarada completa pero agregado ausente: snapshot incoherente, nunca completado con ceros.
    const incomplete = inst({ market: { putVolume: undefined, callVolume: undefined, currentTotalVolume: undefined } });
    expect(incomplete.status).toBe('UNAVAILABLE');
    expect(ev(incomplete, 'PCR_VOLUME.coverage')).toBe('AGGREGATE_NOT_PROVIDED');
  });

  it('CC: strike ≥ Max Pain pasa sin barrera; bajo Max Pain exige Call OI ≥ 25 % entre spot y strike (frontera inclusiva)', () => {
    expect(inst({ strategy: 'COVERED_CALL', market: { selectedStrike: 110 } }).status).toBe('PASS');
    const chain = (c95: number) => [{ strike: 95, callOi: c95, putOi: 0 }, { strike: 105, callOi: 0, putOi: 5000 }, { strike: 115, callOi: 0, putOi: 5000 }];
    const base = { spotPrice: 90, selectedStrike: 98, callOpenInterest: 10000, putOpenInterest: 10000 };
    expect(inst({ strategy: 'COVERED_CALL', market: { ...base, strikes: chain(2500) } }).status).toBe('PASS');
    expect(inst({ strategy: 'COVERED_CALL', market: { ...base, strikes: chain(2499) } }).status).toBe('FAIL');
  });

  it('INS-04: alerta con volumen final en la frontera 2.0x; sesión abierta → provisional sin concluir «normal»', () => {
    expect(ev(inst({ volume: 200 }), 'INS-04.alert')).toBe('UNUSUAL_VOLUME');
    expect(ev(inst({ volume: 199 }), 'INS-04.alert')).toBe('NORMAL');
    const open = '2026-11-09T15:00:00.000Z'; // lunes 10:00 ET
    const live = evaluateInstitucional(institutionalFixture({
      policy: null, context: { asOf: open, evaluatedAt: open },
      market: { selectedStrike: 100, openInterestDate: '2026-11-06', quoteAsOf: '2026-11-09T14:45:00.000Z' },
      input: { observedAt: open, policy: { ...I }, contractVolume: { contractSymbol: occ('P', 100), avgDailyVolume20D: 100, sessionCount: 20, currentVolume: 50, currentSessionDate: '2026-11-09' } },
    }));
    expect(ev(live, 'INS-04.sessionStatus')).toBe('PROVISIONAL');
    expect(ev(live, 'INS-04.alert')).toBe('PROVISIONAL_INCONCLUSIVE');
  });

  // INS-07-A: el límite intradía rige SOLO con la sesión abierta. ASOF_ABIERTO = lunes 11:00 ET.
  const ASOF_ABIERTO = '2026-11-09T16:00:00.000Z';

  it('INS-07-A frescura intradía con la sesión abierta: ≤ 3600 s es válida (inclusivo) y 3601 s es STALE_DATA', () => {
    expect(inst({ asOf: ASOF_ABIERTO, market: { quoteAsOf: '2026-11-09T15:00:00.000Z' } }).status).toBe('PASS'); // exactamente 3600 s
    const stale = inst({ asOf: ASOF_ABIERTO, market: { quoteAsOf: '2026-11-09T14:59:59.000Z' } }); // 3601 s
    expect(stale.status).toBe('UNAVAILABLE');
    expect(ev(stale, 'INS-01.issue.market.quoteAsOf')).toBe('STALE_DATA');
  });

  it('INS-07-C fuera de sesión vale la cotización de la última sesión cerrada aunque exceda el límite intradía', () => {
    // La spec describe la antigüedad de una sesión entera, no de un segundo: 14:30Z son las 09:30 ET, la apertura
    // de esa misma sesión, 6,5 h antes del cierre —el máximo posible dentro de una sesión regular—. Con el límite
    // intradía gobernando la confianza esto daba exactamente 0.
    const dto = inst({ market: { quoteAsOf: '2026-11-09T14:30:00.000Z' } });
    expect(dto.status).toBe('PASS');
    expect(ev(dto, 'INS-01.issue.market.quoteAsOf')).toBeUndefined();
    expect(ev(dto, 'INS-01.ageSeconds')).toBe(23400); // 6,5 h de sesión, medidas desde el cierre
    expect(dto.evidence.find(e => e.metric === 'INS-01.ageSeconds')?.thresholdValue).toBe('NOT_APPLICABLE_OUT_OF_SESSION');
    // Fuera de sesión el límite intradía no se aplica NI como factor de confianza: lo único que la modula es la
    // completitud observada, que aquí es total.
    expect(dto.confidence).toBe(1);
  });

  it('INS-07-C la confianza fuera de sesión no depende de la hora de la cotización dentro de su sesión', () => {
    const alCierre = inst({ market: { quoteAsOf: '2026-11-09T20:59:59.000Z' } });
    const alAbrir = inst({ market: { quoteAsOf: '2026-11-09T14:30:00.000Z' } });
    expect(alAbrir.confidence).toBe(alCierre.confidence);
    expect(alAbrir.status).toBe(alCierre.status);
  });

  it('INS-07-D fuera de sesión, una cotización de una sesión anterior es STALE_DATA', () => {
    const vieja = inst({ market: { quoteAsOf: '2026-11-06T21:00:00.000Z' } });
    expect(vieja.status).toBe('UNAVAILABLE');
    expect(ev(vieja, 'INS-01.issue.market.quoteAsOf')).toBe('STALE_DATA');
  });

  it('INS-07-E una cotización posterior al corte es INVALID_DATA, dentro y fuera de sesión', () => {
    for (const asOf of [ASOF, ASOF_ABIERTO]) {
      const futura = inst({ asOf, market: { quoteAsOf: '2026-11-10T15:00:00.000Z' } });
      expect(futura.status).toBe('UNAVAILABLE');
      expect(ev(futura, 'INS-01.issue.market.quoteAsOf')).toBe('INVALID_DATA');
    }
  });

  it('INS-13-A e INS-13-B declaran la sesión de referencia y el estado del mercado en la evidencia', () => {
    const cerrado = inst();
    expect(ev(cerrado, 'INS-13.referenceSession')).toBe('2026-11-09');
    expect(ev(cerrado, 'INS-13.marketState')).toBe('CLOSED');

    const abierto = inst({ asOf: ASOF_ABIERTO, market: { quoteAsOf: '2026-11-09T15:30:00.000Z' } });
    expect(ev(abierto, 'INS-13.referenceSession')).toBe('2026-11-09');
    expect(ev(abierto, 'INS-13.marketState')).toBe('OPEN');
  });

  it('INS-13-C declara que el horario regular se resuelve sin calendario de festivos', () => {
    expect(inst().limitations.join(' ')).toContain('SIN calendario de festivos');
  });

  it('REGRESIÓN: con el mercado cerrado, la cotización del último cierre ya no deja el core UNAVAILABLE por frescura', () => {
    // Reproduce la medición real contra Alpaca: cotización del cierre del martes y corte de madrugada del miércoles.
    // Contra el código anterior a este Change el resultado era UNAVAILABLE con STALE_DATA (más de 7 h frente a 1 h).
    const dto = inst({
      asOf: '2026-11-25T04:55:00.000Z',
      market: { openInterestDate: '2026-11-20', quoteAsOf: '2026-11-24T21:14:43.040Z' },
      input: {
        // La sesión del volumen actual debe ser la de asOf (23:55 ET del martes 24).
        contractVolume: { contractSymbol: occ('P', 100), avgDailyVolume20D: 100, sessionCount: 20, currentVolume: 150, currentSessionDate: '2026-11-24' },
      },
    });
    expect(dto.status).not.toBe('UNAVAILABLE');
    expect(dto.limitations.join(' ')).not.toContain('excede la antigüedad máxima');
    expect(ev(dto, 'INS-13.referenceSession')).toBe('2026-11-24');
    expect(ev(dto, 'INS-13.marketState')).toBe('CLOSED');
    expect(dto.confidence).toBeGreaterThan(0);
  });

  it('INS-07-B el OI usa su fecha oficial, sin regla intradía; sin `quoteAsOf` u `openInterestDate` es MISSING_DATA y la captura no los sustituye', () => {
    expect(inst({ market: { openInterestDate: '2026-11-02' } }).status).toBe('PASS'); // OI de hace una semana: no se somete a 3600 s
    expect(ev(inst({ market: { quoteAsOf: undefined } }), 'INS-01.issue.market.quoteAsOf')).toBe('MISSING_DATA');
    const noOiDate = inst({ market: { openInterestDate: undefined } });
    expect(noOiDate.status).toBe('UNAVAILABLE');
    expect(ev(noOiDate, 'INS-01.issue.market.openInterestDate')).toBe('MISSING_DATA');
    expect(ev(inst({ market: { openInterestDate: '2026-11-10' } }), 'INS-01.issue.market.openInterestDate')).toBe('INVALID_DATA');
  });

  it('política ausente → UNAVAILABLE con los valores calculados en la evidencia', () => {
    const dto = inst({ input: { policy: undefined } });
    expect(dto.status).toBe('UNAVAILABLE');
    expect(ev(dto, 'INS-03.maxPainStrike')).toBe(100);
    expect(ev(dto, 'INS-04.unusualVolumeRatio')).toBe(1.5);
  });
});
