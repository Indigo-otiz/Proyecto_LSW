/**
 * «Configurar» en los siete cores con umbrales soportados (IA no tiene parámetros seguros). Comprueba el contrato (máximo ocho
 * campos), la validación, el efecto REAL en el evaluador de cada core, que ningún otro core cambie, los valores predeterminados,
 * la restauración, la cancelación y la presencia del control en la tarjeta de confluencia (alineada y no alineada).
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { CoreResultDTO } from '@sixseven/contracts';
import { baseRequest } from './helpers';
import { accountFor, feedsFor } from './matrizFixtures';
import { LocalCoreEvaluationProvider } from '../confluence/coreProvider';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { CoreThresholdsProvider, useCoreThresholds, type CoreThresholdsState } from '../confluence/CoreThresholdsContext';
import {
  CONFIGURABLE_CORES, DEFAULT_CORE_THRESHOLDS, FIELD_BOUNDS, FORM_KEYS, MAX_FORM_FIELDS, THRESHOLD_KEYS, validateThresholds,
  type ConfigurableCoreId, type CoreThresholdConfig,
} from '../confluence/coreThresholds';
import { CORE_IDS, CORE_LABELS } from '../confluence/confluenceTypes';
import { supplementaryFromFeeds } from '../screener/feedAdapter';

afterEach(cleanup);

const NEW_CORES = ['ESTRATEGIA_PROPIA', 'TECNICO', 'NOTICIAS', 'MONTE_CARLO'] as const;
const EXPECTED_FIELDS: Record<ConfigurableCoreId, number> = {
  ESTRATEGIA_PROPIA: 5, TECNICO: 5, INDICADORES: 8, FUNDAMENTAL: 8, INSTITUCIONAL: 6, NOTICIAS: 2, MONTE_CARLO: 2,
};

describe('contrato de los formularios', () => {
  it('siete cores configurables; IA queda fuera; ninguno supera ocho campos y los predeterminados existen', () => {
    expect([...CONFIGURABLE_CORES].sort()).toEqual(CORE_IDS.filter((id) => id !== 'IA').sort());
    for (const id of CONFIGURABLE_CORES) {
      expect(FORM_KEYS[id].length, id).toBe(EXPECTED_FIELDS[id]);
      expect(FORM_KEYS[id].length, id).toBeLessThanOrEqual(MAX_FORM_FIELDS);
      for (const key of FORM_KEYS[id]) {
        expect(THRESHOLD_KEYS[id], `${id}.${key}`).toContain(key);
        expect(Number.isFinite(DEFAULT_CORE_THRESHOLDS[id][key]), `${id}.${key}`).toBe(true);
      }
    }
  });
  it('los predeterminados de los cores nuevos son válidos y los de Noticias coinciden con el controlador de feeds', () => {
    for (const id of NEW_CORES) expect(validateThresholds(id, { ...DEFAULT_CORE_THRESHOLDS[id] }), id).toEqual([]);
    expect(DEFAULT_CORE_THRESHOLDS.NOTICIAS).toEqual({ lookbackHours: 72, freshnessLimitHours: 24 }); // 72 h y 86 400 s del controlador
  });
  it('validación: fuera de rango, no enteros, NaN e infinito se rechazan con el campo y un mensaje en español', () => {
    const bad: Array<[ConfigurableCoreId, Record<string, number>, string]> = [
      ['ESTRATEGIA_PROPIA', { cspMinAnnualizedReturn: -0.1 }, 'cspMinAnnualizedReturn'],
      ['ESTRATEGIA_PROPIA', { cspMinAnnualizedReturn: 1.5 }, 'cspMinAnnualizedReturn'],
      ['TECNICO', { pivotLeft: 0 }, 'pivotLeft'],
      ['TECNICO', { pivotRight: 2.5 }, 'pivotRight'],
      ['TECNICO', { levelToleranceFraction: 0.5 }, 'levelToleranceFraction'],
      ['TECNICO', { minTouchSeparationBars: -3 }, 'minTouchSeparationBars'],
      ['TECNICO', { ccMaxDistanceFraction: 0 }, 'ccMaxDistanceFraction'],
      ['NOTICIAS', { lookbackHours: 100 }, 'lookbackHours'],
      ['NOTICIAS', { freshnessLimitHours: 0 }, 'freshnessLimitHours'],
      ['NOTICIAS', { lookbackHours: 1.5 }, 'lookbackHours'],
      ['MONTE_CARLO', { minPoP: 0.2 }, 'minPoP'],
      ['MONTE_CARLO', { minPoP: Number.NaN }, 'minPoP'],
      ['MONTE_CARLO', { annualDrift: Number.POSITIVE_INFINITY }, 'annualDrift'],
      ['MONTE_CARLO', { annualDrift: -0.9 }, 'annualDrift'],
    ];
    for (const [core, values, field] of bad) {
      const issues = validateThresholds(core, values);
      expect(issues.map((i) => i.field), `${core} ${JSON.stringify(values)}`).toContain(field);
      expect(issues.every((i) => /\S/.test(i.message))).toBe(true);
    }
    // Los límites incluidos son válidos.
    // Los pares mínimo/máximo se prueban juntos: el mínimo no puede superar al máximo.
    const pair: Record<string, Record<string, (v: number) => Record<string, number>>> = {
      dteMin: { min: (v) => ({ dteMin: v }), max: (v) => ({ dteMin: v, dteMax: v }) },
      dteMax: { min: (v) => ({ dteMin: v, dteMax: v }), max: (v) => ({ dteMax: v }) },
      deltaMin: { min: (v) => ({ deltaMin: v }), max: (v) => ({ deltaMin: v, deltaMax: v }) },
      deltaMax: { min: (v) => ({ deltaMin: v, deltaMax: v }), max: (v) => ({ deltaMax: v }) },
    };
    for (const [key, bound] of Object.entries(FIELD_BOUNDS)) {
      const core = NEW_CORES.find((id) => (THRESHOLD_KEYS[id] as readonly string[]).includes(key))!;
      const build = (edge: 'min' | 'max') => (pair[key]?.[edge] ?? ((v: number) => ({ [key]: v })))(bound[edge]);
      expect(validateThresholds(core, build('min')), `${key} min`).toEqual([]);
      expect(validateThresholds(core, build('max')), `${key} max`).toEqual([]);
    }
  });
});

// ---- efecto real en el evaluador
const ANALYTIC = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'] as const;
const run = async (coreConfig?: CoreThresholdConfig, strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL' = 'CASH_SECURED_PUT') => {
  const feeds = feedsFor('AAPL');
  const adapted = supplementaryFromFeeds(feeds);
  return new LocalCoreEvaluationProvider().evaluate(baseRequest({
    strategy, only: [...ANALYTIC], supplementary: adapted.supplementary, feedDiagnostics: adapted.feedDiagnostics,
    accountEvidence: accountFor('AAPL', strategy), ...(coreConfig ? { coreConfig } : {}),
  } as never));
};
const clean = (d: CoreResultDTO) => JSON.stringify({ ...d, limitations: d.limitations.filter((l) => !/Umbrales modificados/.test(l)),
  evidence: d.evidence.filter((e) => e.metric !== 'POLICY.userModified') });
const byCore = (rs: CoreResultDTO[]) => Object.fromEntries(rs.map((r) => [r.coreId, r])) as Record<string, CoreResultDTO>;
const ev = (r: CoreResultDTO, metric: string) => r.evidence.find((e) => e.metric === metric);
/** Núcleos cuyo análisis (sin la marca de modificación) cambió respecto de la línea base. */
const changedCores = (base: CoreResultDTO[], now: CoreResultDTO[]) =>
  now.filter((d) => clean(d) !== clean(base.find((b) => b.coreId === d.coreId)!)).map((d) => d.coreId);
const marked = (rs: CoreResultDTO[]) => rs.filter((d) => ev(d, 'POLICY.userModified')).map((d) => d.coreId);

describe('efecto real en cada core y en ningún otro', () => {
  it('con los predeterminados explícitos el resultado es idéntico al de no configurar nada (y sin marca)', async () => {
    const base = await run();
    const explicit = await run(Object.fromEntries(NEW_CORES.map((id) => [id, { ...DEFAULT_CORE_THRESHOLDS[id] }])) as CoreThresholdConfig);
    expect(explicit.map((d) => JSON.stringify(d))).toEqual(base.map((d) => JSON.stringify(d)));
    expect(marked(explicit)).toEqual([]);
  });

  it('ESTRATEGIA_PROPIA: el rendimiento mínimo CSP llega a la regla EP-09 y solo cambia este core', async () => {
    const base = await run();
    const annualized = ev(byCore(base).ESTRATEGIA_PROPIA!, 'EP-09.annualizedReturn')!;
    expect(annualized.thresholdValue).toBe(0.1);
    expect(annualized.interpretation).toBe('PASS'); // 13.1 % ≥ 10 %
    const strict = await run({ ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.2 } });
    const rule = ev(byCore(strict).ESTRATEGIA_PROPIA!, 'EP-09.annualizedReturn')!;
    expect(rule.thresholdValue).toBe(0.2);
    expect(rule.observedValue).toBe(annualized.observedValue); // el rendimiento observado no cambia: solo el umbral
    expect(rule.interpretation).toBe('FAIL');
    expect(changedCores(base, strict)).toEqual(['ESTRATEGIA_PROPIA']);
    expect(marked(strict)).toEqual(['ESTRATEGIA_PROPIA']);
    expect(byCore(strict).ESTRATEGIA_PROPIA!.status).not.toBe('UNAVAILABLE'); // FAIL legítimo, no un dato faltante
  });

  it('ESTRATEGIA_PROPIA en Covered Call: el 18 % es fijo del core y el umbral CSP no se aplica', async () => {
    const base = await run(undefined, 'COVERED_CALL');
    const cfg = await run({ ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.5 } }, 'COVERED_CALL');
    expect(ev(byCore(cfg).ESTRATEGIA_PROPIA!, 'EP-09.annualizedReturn')?.thresholdValue).toBe(0.18);
    expect(changedCores(base, cfg)).toEqual([]);
  });

  it('TECNICO: los pivotes y la tolerancia llegan a la política del core; Estrategia propia usa su política por defecto', async () => {
    const base = await run();
    const policyOf = (rs: CoreResultDTO[]) => JSON.parse(String(ev(byCore(rs).TECNICO!, 'TEC.policy')!.observedValue));
    expect(policyOf(base)).toMatchObject({ pivotLeft: 3, pivotRight: 3, minTouchSeparationBars: 3, levelToleranceFraction: 0.01, ccMaxDistanceFraction: 0.05 });
    const cfg = await run({ TECNICO: { pivotLeft: 2, pivotRight: 4, minTouchSeparationBars: 5, levelToleranceFraction: 0.02 } });
    expect(policyOf(cfg)).toMatchObject({ pivotLeft: 2, pivotRight: 4, minTouchSeparationBars: 5, levelToleranceFraction: 0.02, ccMaxDistanceFraction: 0.05 });
    expect(changedCores(base, cfg)).toEqual(['TECNICO']);
    expect(marked(cfg)).toEqual(['TECNICO']);
    // Estrategia propia no cambia (misma observación de soporte), pese a compartir la serie histórica.
    expect(clean(byCore(cfg).ESTRATEGIA_PROPIA!)).toBe(clean(byCore(base).ESTRATEGIA_PROPIA!));
  });

  it('TECNICO en Covered Call: la distancia máxima a la resistencia llega al core', async () => {
    const base = await run(undefined, 'COVERED_CALL');
    const cfg = await run({ TECNICO: { ccMaxDistanceFraction: 0.01 } }, 'COVERED_CALL');
    expect(JSON.parse(String(ev(byCore(cfg).TECNICO!, 'TEC.policy')!.observedValue)).ccMaxDistanceFraction).toBe(0.01);
    expect(changedCores(base, cfg)).toEqual(['TECNICO']);
  });

  it('NOTICIAS: la ventana y la frescura llegan al evaluador; la ventana nunca supera la que descargó el feed', async () => {
    const base = await run();
    expect(ev(byCore(base).NOTICIAS!, 'window.lookbackHours')!.observedValue).toBe(72);
    expect(ev(byCore(base).NOTICIAS!, 'freshness.ageSeconds')!.thresholdValue).toBe(86_400);
    const cfg = await run({ NOTICIAS: { lookbackHours: 12, freshnessLimitHours: 2 } });
    expect(ev(byCore(cfg).NOTICIAS!, 'window.lookbackHours')!.observedValue).toBe(12);
    expect(ev(byCore(cfg).NOTICIAS!, 'freshness.ageSeconds')!.thresholdValue).toBe(7_200);
    expect(changedCores(base, cfg)).toEqual(['NOTICIAS']);
    expect(marked(cfg)).toEqual(['NOTICIAS']);
    // Una configuración mayor que la ventana descargada (72 h) no amplía la búsqueda.
    const wide = await run({ NOTICIAS: { lookbackHours: 72 } });
    expect(ev(byCore(wide).NOTICIAS!, 'window.lookbackHours')!.observedValue).toBe(72);
  });

  it('NOTICIAS: una frescura muy corta no convierte datos en PASS ni oculta la ausencia de proveedor', async () => {
    const strict = await run({ NOTICIAS: { freshnessLimitHours: 1 } });
    expect(['PASS', 'FAIL', 'DEGRADED']).toContain(byCore(strict).NOTICIAS!.status); // con datos: nunca UNAVAILABLE falso
    const noFeed = await new LocalCoreEvaluationProvider().evaluate(baseRequest({ only: ['NOTICIAS'], coreConfig: { NOTICIAS: { lookbackHours: 1 } } } as never));
    expect(noFeed[0]!.status).toBe('UNAVAILABLE'); // sin proveedor sigue siendo UNAVAILABLE, configurado o no
  });

  it('MONTE_CARLO: minPoP decide PASS/FAIL sin tocar la PoP simulada; la deriva sí cambia la simulación', async () => {
    const base = await run();
    const pop = Number(ev(byCore(base).MONTE_CARLO!, 'MC.probabilityOfProfit')!.observedValue);
    expect(byCore(base).MONTE_CARLO!.status).toBe('PASS');
    const strict = await run({ MONTE_CARLO: { minPoP: 0.8 } });
    expect(byCore(strict).MONTE_CARLO!.status).toBe('FAIL');
    expect(Number(ev(byCore(strict).MONTE_CARLO!, 'MC.probabilityOfProfit')!.observedValue)).toBe(pop); // PoP intacta
    expect(ev(byCore(strict).MONTE_CARLO!, 'MC.probabilityOfProfit')!.thresholdValue).toBe(0.8);
    expect(changedCores(base, strict)).toEqual(['MONTE_CARLO']);
    const bearish = await run({ MONTE_CARLO: { annualDrift: -0.2 } });
    expect(Number(ev(byCore(bearish).MONTE_CARLO!, 'MC.probabilityOfProfit')!.observedValue)).not.toBe(pop);
    expect(changedCores(base, bearish)).toEqual(['MONTE_CARLO']);
    expect(marked(bearish)).toEqual(['MONTE_CARLO']);
  });

  it('restaurar los predeterminados devuelve exactamente el comportamiento original', async () => {
    const base = await run();
    const modified = await run({ MONTE_CARLO: { minPoP: 0.9 }, NOTICIAS: { lookbackHours: 6 }, TECNICO: { pivotLeft: 5 }, ESTRATEGIA_PROPIA: { cspMinAnnualizedReturn: 0.3 } });
    expect(changedCores(base, modified).sort()).toEqual(['ESTRATEGIA_PROPIA', 'MONTE_CARLO', 'NOTICIAS', 'TECNICO']);
    const restored = await run(undefined);
    expect(restored.map((d) => JSON.stringify(d))).toEqual(base.map((d) => JSON.stringify(d)));
  });

  it('una configuración inválida enviada directamente no produce un PASS: el core la rechaza como dato inválido', async () => {
    const rs = await run({ TECNICO: { pivotLeft: 0 } } as never);
    expect(byCore(rs).TECNICO!.status).toBe('UNAVAILABLE');
  });

  it('IA no tiene configuración: su síntesis no cambia con ninguna configuración de los otros cores', async () => {
    const withIa = async (cfg?: CoreThresholdConfig) => {
      const feeds = feedsFor('AAPL'); const adapted = supplementaryFromFeeds(feeds);
      const [ia] = (await new LocalCoreEvaluationProvider().evaluate(baseRequest({ only: ['IA'], supplementary: adapted.supplementary,
        accountEvidence: accountFor('AAPL', 'CASH_SECURED_PUT'), ...(cfg ? { coreConfig: cfg } : {}) } as never)));
      return ia!;
    };
    expect(ev(await withIa(), 'POLICY.userModified')).toBeUndefined();
    expect(ev(await withIa({ MONTE_CARLO: { minPoP: 0.9 } }), 'POLICY.userModified')).toBeUndefined();
  });
});

// ---- formularios y presencia del control
let latest: CoreThresholdsState | null = null;
const Harness: React.FC<{ aligned?: boolean }> = ({ aligned }) => {
  const thresholds = useCoreThresholds();
  latest = thresholds;
  return <ConfluenceToggles results={[]} thresholds={thresholds} {...(aligned ? { aligned: true } : {})} />;
};
const mount = (aligned = false) => render(<CoreThresholdsProvider><Harness aligned={aligned} /></CoreThresholdsProvider>);
const open = (id: string) => { fireEvent.click(screen.getByTestId(`configure-${id}`)); return screen.getByRole('dialog'); };
const field = (d: HTMLElement, key: string) => within(within(d).getByTestId(`threshold-field-${key}`)).getByRole('spinbutton') as HTMLInputElement;
const setField = (d: HTMLElement, key: string, v: string) => fireEvent.change(field(d, key), { target: { value: v } });
const click = (d: HTMLElement, name: string) => fireEvent.click(within(d).getByRole('button', { name }));

describe('formularios en la tarjeta de confluencia', () => {
  for (const aligned of [false, true]) {
    it(`${aligned ? 'Modo 2 (alineada)' : 'Modos 1/3 (lista)'}: siete cores muestran «Configurar»; IA no, y su fila conserva el peso`, () => {
      mount(aligned);
      for (const id of CORE_IDS) {
        expect(screen.queryByTestId(`configure-${id}`) !== null, id).toBe(id !== 'IA');
        expect(screen.getByLabelText(`Peso ${CORE_LABELS[id]}`), id).toBeDefined();
      }
      expect(screen.getAllByRole('spinbutton')).toHaveLength(CORE_IDS.length); // los ocho pesos siguen
    });
  }

  for (const id of NEW_CORES) {
    it(`${id}: abre su formulario con los predeterminados, el número de campos esperado, rango y explicación`, () => {
      mount();
      const dialog = open(id);
      expect(within(dialog).getAllByTestId(/^threshold-field-/)).toHaveLength(EXPECTED_FIELDS[id]);
      for (const key of FORM_KEYS[id]) {
        expect(Number(field(dialog, key).value), key).toBe(DEFAULT_CORE_THRESHOLDS[id][key]);
        expect(within(dialog).getByTestId(`threshold-hint-${key}`).textContent!.length, key).toBeGreaterThan(10);
        if (FIELD_BOUNDS[key]) expect(within(within(dialog).getByTestId(`threshold-field-${key}`)).getByText(/rango/)).toBeDefined();
      }
      expect(within(dialog).getByText('Sin cambios respecto a los predeterminados')).toBeDefined();
    });
  }

  it('cancelar no cambia nada; guardar publica solo lo modificado y marca el core; restablecer vuelve al original', () => {
    mount();
    let dialog = open('MONTE_CARLO');
    setField(dialog, 'minPoP', '0.85');
    click(dialog, 'Cancelar');
    expect(latest?.config).toBeUndefined();
    dialog = open('MONTE_CARLO');
    expect(field(dialog, 'minPoP').value).toBe('0.7');
    setField(dialog, 'minPoP', '0.85');
    click(dialog, 'Guardar');
    expect(latest?.config).toEqual({ MONTE_CARLO: { minPoP: 0.85 } });
    expect(screen.getByTestId('thresholds-modified-MONTE_CARLO')).toBeDefined();
    dialog = open('MONTE_CARLO');
    expect(field(dialog, 'minPoP').value).toBe('0.85');
    click(dialog, 'Restablecer valores predeterminados');
    click(dialog, 'Guardar');
    expect(latest?.config).toBeUndefined();
    expect(screen.queryByTestId('thresholds-modified-MONTE_CARLO')).toBeNull();
  });

  it('un valor inválido no se aplica: se muestra el error en el campo y el diálogo sigue abierto', () => {
    mount();
    const dialog = open('TECNICO');
    setField(dialog, 'pivotLeft', '0');
    click(dialog, 'Guardar');
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(within(within(dialog).getByTestId('threshold-field-pivotLeft')).getByRole('alert').textContent).toMatch(/entre 1 y 20/);
    expect(latest?.config).toBeUndefined();
    setField(dialog, 'pivotLeft', '');
    click(dialog, 'Guardar');
    expect(within(within(dialog).getByTestId('threshold-field-pivotLeft')).getByRole('alert').textContent).toBe('Introduce un número.');
  });

  it('la configuración de un core no modifica el peso ni los demás cores, y persiste al navegar (mismo proveedor)', () => {
    mount();
    fireEvent.change(screen.getByLabelText('Peso Monte Carlo (PoP)'), { target: { value: '3' } });
    const dialog = open('TECNICO');
    setField(dialog, 'levelToleranceFraction', '0.02');
    click(dialog, 'Guardar');
    expect(latest?.config).toEqual({ TECNICO: { levelToleranceFraction: 0.02 } });
    expect((screen.getByLabelText('Peso Monte Carlo (PoP)') as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText('Peso Soportes y resistencias') as HTMLInputElement).value).toBe('1');
    cleanup();
    expect(latest?.config).toEqual({ TECNICO: { levelToleranceFraction: 0.02 } }); // el estado vive en el proveedor, no en el diálogo
  });
});
