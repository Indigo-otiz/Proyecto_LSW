/** Grupo 4 de `v2-umbrales-editables-cores`: `coreConfig` en el proveedor y marca [UMB-ED-08]. */
import { describe, expect, it } from 'vitest';
import type { CoreEvaluationContext, CoreResultDTO } from '@sixseven/contracts';
import { baseRequest, d1bCspRequest } from './helpers';
import { DEFAULT_PLUGINS, LocalCoreEvaluationProvider, USER_MODIFIED_METRIC } from '../confluence/coreProvider';
import { ACADEMIC_POLICY_C05, USER_MODIFIED_POLICY_SUFFIX } from '@sixseven/quant-core/cores';
import { DEFAULT_CORE_THRESHOLDS, USER_MODIFIED_SUFFIX, changedThresholds, derivedPolicy, validateThresholds } from '../confluence/coreThresholds';

const provider = new LocalCoreEvaluationProvider();
const mark = (dto: CoreResultDTO | undefined) => dto?.evidence.find((e) => e.metric === USER_MODIFIED_METRIC);
const by = (results: CoreResultDTO[]) => Object.fromEntries(results.map((r) => [r.coreId, r]));

/** Captura el contexto que recibe un core, sin alterar a los demás. */
function capturing(coreId: 'INSTITUCIONAL' | 'FUNDAMENTAL') {
  const seen: CoreEvaluationContext[] = [];
  const plugins = { ...DEFAULT_PLUGINS, [coreId]: { ...DEFAULT_PLUGINS[coreId], evaluate: (ctx: CoreEvaluationContext) => {
    seen.push(ctx); return DEFAULT_PLUGINS[coreId].evaluate(ctx);
  } } };
  return { seen, provider: new LocalCoreEvaluationProvider(plugins) };
}

describe('coreThresholds', () => {
  it('predeterminados de la política C05 y de D05', () => {
    expect(DEFAULT_CORE_THRESHOLDS.FUNDAMENTAL).toMatchObject({ maxDebtToEquity: 2, minCurrentRatio: 1, vetoCurrentRatio: 0.8 });
    expect(DEFAULT_CORE_THRESHOLDS.INSTITUCIONAL).toMatchObject({ maxPcrCsp: 1.3, minOiCoverageFraction: 0.4,
      minVolumeHistoryCoverageFraction: ACADEMIC_POLICY_C05.institucional.minVolumeHistoryCoverageFraction });
    expect(DEFAULT_CORE_THRESHOLDS.INDICADORES).toMatchObject({ rsiPeriod: 14, passScore: 0.7, emaLong: 200 });
    expect(Object.keys(DEFAULT_CORE_THRESHOLDS.FUNDAMENTAL)).toHaveLength(8);
    expect(Object.keys(DEFAULT_CORE_THRESHOLDS.INSTITUCIONAL)).toHaveLength(6);
    expect(Object.keys(DEFAULT_CORE_THRESHOLDS.INDICADORES)).toHaveLength(16);
  });
  it('UMB-ED-05-B un valor igual al predeterminado no cuenta como cambio', () => {
    expect(changedThresholds('INDICADORES', { INDICADORES: { rsiLower: 35 } })).toEqual([]);
    expect(changedThresholds('INDICADORES', { INDICADORES: { rsiLower: 30 } })).toEqual([{ key: 'rsiLower', used: 30, defaultValue: 35 }]);
  });
  it('UMB-ED-03 valida con las reglas de los cores y el límite de histórico', () => {
    expect(validateThresholds('FUNDAMENTAL', { vetoCurrentRatio: 1.2 })).toEqual([
      { field: 'vetoCurrentRatio', code: 'INVALID_DATA', message: 'Veto threshold must not exceed the healthy threshold' }]);
    expect(validateThresholds('INSTITUCIONAL', { maxPcrCsp: -1 }).map((i) => i.field)).toEqual(['maxPcrCsp']);
    expect(validateThresholds('INDICADORES', { emaShort: 50, emaMedium: 20 }).map((i) => i.field)).toEqual(['emaMedium']);
    expect(validateThresholds('INDICADORES', { emaLong: 300 })).toEqual([{ field: 'emaLong', code: 'UI_HISTORY_LIMIT',
      message: 'Se requerirían 300 velas y el máximo admitido es 280.' }]);
    expect(validateThresholds('INDICADORES', { emaLong: 280 })).toEqual([]);
    expect(validateThresholds('INDICADORES', { adxPeriod: 150 }).map((i) => i.field)).toEqual(['adxPeriod']);
    expect(validateThresholds('FUNDAMENTAL', { ...DEFAULT_CORE_THRESHOLDS.FUNDAMENTAL })).toEqual([]);
  });
  it('fija los textos de coherencia de C05 que el diálogo traduce', () => {
    const messages = [
      ...validateThresholds('FUNDAMENTAL', { vetoCurrentRatio: 1.2 }),
      ...validateThresholds('FUNDAMENTAL', { vetoQuickRatio: 0 }),
      ...validateThresholds('FUNDAMENTAL', { ccMaxDebtToEquity: 1 }),
    ].map((i) => i.message);
    expect(messages).toEqual([
      'Veto threshold must not exceed the healthy threshold',
      'Veto threshold must be strictly positive',
      'CC ceiling must not be below the general ceiling',
    ]);
  });
});

describe('Revisión de código: sufijo único y parámetros del suministro', () => {
  it('la UI usa el mismo sufijo de política derivada que reconoce el core', () => {
    expect(USER_MODIFIED_SUFFIX).toBe(USER_MODIFIED_POLICY_SUFFIX);
    expect(String(derivedPolicy('FUNDAMENTAL', { FUNDAMENTAL: { maxDebtToEquity: 1 } }).id).endsWith(USER_MODIFIED_POLICY_SUFFIX)).toBe(true);
  });
  it('un suministro no puede fijar ni pisar los parámetros de INDICADORES', async () => {
    const supplied = { INDICADORES: { parameters: { rsiLower: 10 } } };
    const withUser = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], supplementary: supplied, coreConfig: { INDICADORES: { rsiLower: 30 } } })));
    expect(withUser.INDICADORES!.evidence.find((e) => e.metric === 'rsi14')?.thresholdValue).toBe('<30 CSP; >65 CC');
    expect(mark(withUser.INDICADORES)?.observedValue).toBe('rsiLower: 30 (predeterminado 35)');
    const plain = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'] })));
    const noUser = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], supplementary: supplied })));
    expect(noUser).toEqual(plain);
  });
});

describe('UMB-ED-06 uso de la configuración', () => {
  it('configuración igual a los predeterminados produce los mismos resultados que sin configuración', async () => {
    const plain = await provider.evaluate(baseRequest());
    const same = await provider.evaluate(baseRequest({ coreConfig: {
      INDICADORES: { ...DEFAULT_CORE_THRESHOLDS.INDICADORES }, FUNDAMENTAL: { maxDebtToEquity: 2 } } }));
    expect(same).toEqual(plain);
  });

  it('INDICADORES recibe los parámetros y lleva la marca', async () => {
    const results = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], coreConfig: { INDICADORES: { adxFavorableMax: 30 } } })));
    const dto = results.INDICADORES!;
    expect(dto.evidence.find((e) => e.metric === 'adx14')?.thresholdValue).toBe('15..30 favorable; >35 desfavorable');
    expect(mark(dto)?.observedValue).toBe('adxFavorableMax: 30 (predeterminado 25)');
    expect(mark(dto)?.thresholdValue).toBe('Predeterminado del proyecto');
    expect(dto.limitations.join(' ')).toContain('Umbrales modificados por el usuario');
  });

  it('FUNDAMENTAL usa la política derivada, sustituyendo la del suministro', async () => {
    const { seen, provider: p } = capturing('FUNDAMENTAL');
    const req = d1bCspRequest({ only: ['FUNDAMENTAL'], coreConfig: { FUNDAMENTAL: { maxDebtToEquity: 1.0 } } });
    const supplied = { ...req.supplementary!.FUNDAMENTAL!, fundamentalInput: {
      ...(req.supplementary!.FUNDAMENTAL!.fundamentalInput as object), policy: { id: 'SUPPLIED' } } };
    const results = by(await p.evaluate({ ...req, supplementary: { ...req.supplementary, FUNDAMENTAL: supplied } }));
    const policy = (seen[0]!.fundamentalInput as { policy: Record<string, unknown> }).policy;
    expect(policy).toMatchObject({ maxDebtToEquity: 1, id: `${ACADEMIC_POLICY_C05.fundamental.id}+USER_MODIFIED` });
    expect(String(policy.approvalRef)).toContain('sin aprobación');
    expect(results.FUNDAMENTAL!.status).toBe('FAIL');
    expect(mark(results.FUNDAMENTAL)?.observedValue).toBe('maxDebtToEquity: 1 (predeterminado 2)');
  });

  it('sin configuración se conserva una política del suministro (comportamiento vigente)', async () => {
    const { seen, provider: p } = capturing('INSTITUCIONAL');
    await p.evaluate(baseRequest({ only: ['INSTITUCIONAL'], supplementary: { INSTITUCIONAL: { institutionalInput: { policy: { id: 'SUPPLIED' } } } } }));
    expect((seen[0]!.institutionalInput as { policy: { id: string } }).policy.id).toBe('SUPPLIED');
  });

  it('INSTITUCIONAL recibe la política derivada y la marca', async () => {
    const { seen, provider: p } = capturing('INSTITUCIONAL');
    const results = by(await p.evaluate(baseRequest({ only: ['INSTITUCIONAL'], coreConfig: { INSTITUCIONAL: { maxPcrCsp: 1.1 } },
      supplementary: { INSTITUCIONAL: { institutionalInput: { observedAt: '2026-11-10T20:00:00.000Z' } } } })));
    expect((seen[0]!.institutionalInput as { policy: Record<string, unknown> }).policy).toMatchObject({ maxPcrCsp: 1.1, minOiCoverageFraction: 0.4 });
    expect(mark(results.INSTITUCIONAL)?.observedValue).toBe('maxPcrCsp: 1.1 (predeterminado 1.3)');
  });

  it('UMB-ED-02-B la cobertura mínima del historial llega a la política derivada con la marca', async () => {
    const { seen, provider: p } = capturing('INSTITUCIONAL');
    const results = by(await p.evaluate(baseRequest({ only: ['INSTITUCIONAL'], coreConfig: { INSTITUCIONAL: { minVolumeHistoryCoverageFraction: 0.6 } },
      supplementary: { INSTITUCIONAL: { institutionalInput: { observedAt: '2026-11-10T20:00:00.000Z' } } } })));
    const policy = (seen[0]!.institutionalInput as { policy: Record<string, unknown> }).policy;
    expect(policy).toMatchObject({ minVolumeHistoryCoverageFraction: 0.6, id: `${ACADEMIC_POLICY_C05.institucional.id}${USER_MODIFIED_SUFFIX}` });
    expect(mark(results.INSTITUCIONAL)?.observedValue).toBe('minVolumeHistoryCoverageFraction: 0.6 (predeterminado 0.4)');
  });

  it('UMB-ED-02-B validación de la cobertura del historial con el esquema de quant-core', () => {
    expect(validateThresholds('INSTITUCIONAL', { minVolumeHistoryCoverageFraction: 0.6 })).toEqual([]);
    for (const value of [0, 1.5]) {
      expect(validateThresholds('INSTITUCIONAL', { minVolumeHistoryCoverageFraction: value }).map((i) => i.field))
        .toEqual(['minVolumeHistoryCoverageFraction']);
    }
  });

  it('D4 un cambio en otra clave sin la nueva completa la cobertura del historial con el predeterminado', async () => {
    const { seen, provider: p } = capturing('INSTITUCIONAL');
    const results = by(await p.evaluate(baseRequest({ only: ['INSTITUCIONAL'], coreConfig: { INSTITUCIONAL: { maxPcrCsp: 1.1 } },
      supplementary: { INSTITUCIONAL: { institutionalInput: { observedAt: '2026-11-10T20:00:00.000Z' } } } })));
    const policy = (seen[0]!.institutionalInput as { policy: Record<string, unknown> }).policy;
    expect(policy.minVolumeHistoryCoverageFraction).toBe(ACADEMIC_POLICY_C05.institucional.minVolumeHistoryCoverageFraction);
    expect(mark(results.INSTITUCIONAL)?.observedValue).toBe('maxPcrCsp: 1.1 (predeterminado 1.3)');
  });

  it('UMB-ED-03-D configuración FUNDAMENTAL inválida: UNAVAILABLE, nunca PASS, con marca', async () => {
    const results = by(await provider.evaluate(d1bCspRequest({ only: ['FUNDAMENTAL'], coreConfig: { FUNDAMENTAL: { vetoCurrentRatio: 1.2 } } })));
    expect(results.FUNDAMENTAL!.status).toBe('UNAVAILABLE');
    expect(mark(results.FUNDAMENTAL)).toBeDefined();
  });
});

describe('UMB-ED-08 marca en todas las rutas', () => {
  it('A/B: solo con valores distintos', async () => {
    const plain = by(await provider.evaluate(baseRequest()));
    for (const dto of Object.values(plain)) expect(mark(dto)).toBeUndefined();
  });
  it('C: entrada rechazada por parámetros incoherentes', async () => {
    const results = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], coreConfig: { INDICADORES: { macdFast: 30 } } })));
    expect(results.INDICADORES!.status).toBe('UNAVAILABLE');
    expect(results.INDICADORES!.explanation).toContain('parameters.macdSlow');
    expect(mark(results.INDICADORES)?.observedValue).toBe('macdFast: 30 (predeterminado 12)');
  });
  it('C: feed ausente con configuración modificada', async () => {
    const results = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], coreConfig: { INDICADORES: { rsiLower: 30 } },
      feedDiagnostics: { INDICADORES: { status: 'UNAVAILABLE', reasonCode: 'NOT_PROVIDED', message: 'sin velas', observedAt: '2026-11-10T20:00:00.000Z' } } })));
    expect(results.INDICADORES!.status).toBe('UNAVAILABLE');
    expect(mark(results.INDICADORES)).toBeDefined();
  });
  it('C: sin velas con configuración modificada', async () => {
    const results = by(await provider.evaluate(baseRequest({ only: ['INDICADORES'], candles: null, coreConfig: { INDICADORES: { rsiLower: 30 } } })));
    expect(results.INDICADORES!.status).toBe('UNAVAILABLE');
    expect(mark(results.INDICADORES)).toBeDefined();
  });
  it('D: ESTRATEGIA_PROPIA en CSP lleva la marca de FUNDAMENTAL', async () => {
    const results = by(await provider.evaluate(d1bCspRequest({ coreConfig: { FUNDAMENTAL: { maxDebtToEquity: 1.0 } } })));
    expect(mark(results.ESTRATEGIA_PROPIA)?.observedValue).toBe('maxDebtToEquity: 1 (predeterminado 2)');
    const plain = by(await provider.evaluate(d1bCspRequest({ coreConfig: { INDICADORES: { rsiLower: 30 } } })));
    expect(mark(plain.ESTRATEGIA_PROPIA)).toBeUndefined();
  });
});
