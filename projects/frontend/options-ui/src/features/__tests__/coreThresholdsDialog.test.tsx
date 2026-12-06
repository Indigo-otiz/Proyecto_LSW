/** Grupo 5 de `v2-umbrales-editables-cores`: diálogo de configuración y control «Configurar». */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { ConfluenceToggles } from '../confluence/ConfluenceToggles';
import { CoreThresholdsProvider, useCoreThresholds, type CoreThresholdsState } from '../confluence/CoreThresholdsContext';
import { UI_MAX_INDICATOR_BARS } from '../confluence/coreThresholds';
import { CORE_IDS, CORE_LABELS } from '../confluence/confluenceTypes';

afterEach(cleanup);

let latest: CoreThresholdsState | null = null;
const Harness: React.FC = () => {
  const thresholds = useCoreThresholds();
  latest = thresholds;
  return <ConfluenceToggles results={[]} thresholds={thresholds} />;
};
const mountHarness = () => render(<CoreThresholdsProvider><Harness /></CoreThresholdsProvider>);
const open = (coreId: string) => {
  fireEvent.click(screen.getByTestId(`configure-${coreId}`));
  return screen.getByRole('dialog');
};
const field = (dialog: HTMLElement, key: string) =>
  within(within(dialog).getByTestId(`threshold-field-${key}`)).getByRole('spinbutton') as HTMLInputElement;
const setField = (dialog: HTMLElement, key: string, value: string) => fireEvent.change(field(dialog, key), { target: { value } });
const save = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));

describe('UMB-ED-01 configuración por core', () => {
  it('A: «Configurar» abre el diálogo accesible con el foco en el primer campo', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('heading', { name: 'Configuración de Indicadores técnicos' })).toBeDefined();
    expect(screen.getByRole('dialog', { name: 'Configuración de Indicadores técnicos' })).toBe(dialog);
    expect(document.activeElement).toBe(field(dialog, 'rsiPeriod'));
  });
  it('B: los siete cores con umbrales soportados ofrecen el control; IA no (sin parámetros seguros)', () => {
    mountHarness();
    for (const id of CORE_IDS) {
      const expected = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'INSTITUCIONAL', 'NOTICIAS', 'MONTE_CARLO'].includes(id);
      expect(screen.queryByTestId(`configure-${id}`) !== null, id).toBe(expected);
    }
    expect(screen.getByRole('button', { name: `Configurar umbrales de ${CORE_LABELS.FUNDAMENTAL}` })).toBeDefined();
  });
  it('Tab y Mayús+Tab no sacan el foco del diálogo', () => {
    mountHarness();
    const dialog = open('INSTITUCIONAL');
    const saveButton = within(dialog).getByRole('button', { name: 'Guardar' });
    saveButton.focus();
    fireEvent.keyDown(saveButton, { key: 'Tab' });
    expect(document.activeElement).toBe(field(dialog, 'maxPcrCsp'));
    fireEvent.keyDown(field(dialog, 'maxPcrCsp'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(saveButton);
  });
  it('sin estado de umbrales el panel no muestra «Configurar»', () => {
    render(<ConfluenceToggles results={[]} />);
    expect(screen.queryByText('Configurar')).toBeNull();
  });
});

describe('UMB-ED-02 / UMB-ED-09 campos y predeterminados', () => {
  it('UMB-ED-09-A: FUNDAMENTAL abre con la política C05 sin campos modificados', () => {
    mountHarness();
    const dialog = open('FUNDAMENTAL');
    expect(field(dialog, 'maxDebtToEquity').value).toBe('2');
    expect(field(dialog, 'minCurrentRatio').value).toBe('1');
    expect(field(dialog, 'vetoCurrentRatio').value).toBe('0.8');
    expect(within(dialog).queryAllByTestId(/^threshold-modified-/)).toHaveLength(0);
    expect(within(dialog).getAllByTestId(/^threshold-field-/)).toHaveLength(8);
  });
  it('UMB-ED-02-A: no se ofrecen identificador, referencia, frescura ni maxPcrOi', () => {
    mountHarness();
    for (const coreId of ['FUNDAMENTAL', 'INSTITUCIONAL']) {
      const dialog = open(coreId);
      for (const key of ['id', 'approvalRef', 'freshnessBasis', 'maxObservationAgeSeconds', 'maxPcrOi']) {
        expect(within(dialog).queryByTestId(`threshold-field-${key}`)).toBeNull();
      }
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    }
    expect(within(open('INSTITUCIONAL')).getAllByTestId(/^threshold-field-/)).toHaveLength(6);
  });
  it('UMB-ED-09-B: un valor distinto del predeterminado se indica junto al campo', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    expect(within(dialog).getAllByTestId(/^threshold-field-/)).toHaveLength(8); // el contrato admite 16 parámetros; el formulario muestra 8
    setField(dialog, 'rsiLower', '30');
    expect(within(dialog).getByTestId('threshold-modified-rsiLower')).toBeDefined();
    expect(within(dialog.querySelector('[data-testid="threshold-field-rsiLower"]') as HTMLElement).getByText(/Predeterminado: 35/)).toBeDefined();
  });
});

describe('UMB-ED-03 / UMB-ED-04 validación', () => {
  it('03-A: veto por encima del valor sano bloquea el guardado', () => {
    mountHarness();
    const dialog = open('FUNDAMENTAL');
    setField(dialog, 'vetoCurrentRatio', '1.2');
    save(dialog);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('alert').textContent).toBe('El valor de veto no puede superar el valor sano.');
    expect(field(dialog, 'vetoCurrentRatio').getAttribute('aria-invalid')).toBe('true');
    expect(latest?.config).toBeUndefined();
  });
  it('02-B: cobertura mínima del historial de volumen precargada, editable, validada y restablecible', () => {
    mountHarness();
    let dialog = open('INSTITUCIONAL');
    expect(field(dialog, 'minVolumeHistoryCoverageFraction').value).toBe('0.4');
    expect(within(dialog).getByRole('group', { name: 'Historial del contrato' })).toBeDefined();
    for (const value of ['0', '1.5']) {
      setField(dialog, 'minVolumeHistoryCoverageFraction', value);
      save(dialog);
      expect(screen.getByRole('dialog')).toBe(dialog);
      const alert = within(within(dialog).getByTestId('threshold-field-minVolumeHistoryCoverageFraction')).getByRole('alert');
      expect(alert.textContent).toBe('Valor fuera del rango permitido para este campo.');
      const input = field(dialog, 'minVolumeHistoryCoverageFraction');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toContain(alert.id);
      expect(latest?.config).toBeUndefined();
    }
    setField(dialog, 'minVolumeHistoryCoverageFraction', '0.6');
    save(dialog);
    expect(latest?.config).toEqual({ INSTITUCIONAL: { minVolumeHistoryCoverageFraction: 0.6 } });
    expect(screen.getByTestId('thresholds-modified-INSTITUCIONAL')).toBeDefined();
    dialog = open('INSTITUCIONAL');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restablecer valores predeterminados' }));
    expect(field(dialog, 'minVolumeHistoryCoverageFraction').value).toBe('0.4');
    save(dialog);
    expect(latest?.config).toBeUndefined();
  });
  it('03-B: medias desordenadas', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    setField(dialog, 'emaShort', '50');
    setField(dialog, 'emaMedium', '20');
    save(dialog);
    expect(within(dialog).getByRole('alert').textContent).toContain('corta < media < larga');
  });
  it('03-C: valor negativo rechazado como lo haría el core', () => {
    mountHarness();
    const dialog = open('INSTITUCIONAL');
    setField(dialog, 'maxPcrCsp', '-1');
    save(dialog);
    expect(within(dialog).getByRole('alert').textContent).toBe('Valor fuera del rango permitido para este campo.');
  });
  it('campo vacío no se guarda', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    setField(dialog, 'passScore', '');
    save(dialog);
    expect(within(dialog).getByRole('alert').textContent).toBe('Introduce un número.');
  });
  it(`04-A: EMA larga 300 supera el histórico de ${UI_MAX_INDICATOR_BARS} velas`, () => {
    mountHarness();
    const dialog = open('INDICADORES');
    setField(dialog, 'emaLong', '300');
    save(dialog);
    expect(within(dialog).getByRole('alert').textContent).toBe('Se requerirían 300 velas y el máximo admitido es 280.');
  });
});

describe('UMB-ED-05 / UMB-ED-06 guardar, restablecer y cancelar', () => {
  it('guardar publica solo los cambios y marca el core', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    setField(dialog, 'emaLong', '150');
    save(dialog);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest?.config).toEqual({ INDICADORES: { emaLong: 150 } });
    expect(screen.getByTestId('thresholds-modified-INDICADORES')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByTestId('configure-INDICADORES'));
    // Reabrir muestra el valor guardado.
    expect(field(open('INDICADORES'), 'emaLong').value).toBe('150');
  });
  it('05-A: restablecer y guardar vuelve a los predeterminados', () => {
    mountHarness();
    let dialog = open('INSTITUCIONAL');
    setField(dialog, 'maxPcrCsp', '1.1');
    setField(dialog, 'unusualVolumeThreshold', '3');
    setField(dialog, 'minOiCoverageFraction', '0.5');
    save(dialog);
    expect(Object.keys(latest?.config?.INSTITUCIONAL ?? {})).toHaveLength(3);
    dialog = open('INSTITUCIONAL');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restablecer valores predeterminados' }));
    expect(field(dialog, 'maxPcrCsp').value).toBe('1.3');
    save(dialog);
    expect(latest?.config).toBeUndefined();
    expect(screen.queryByTestId('thresholds-modified-INSTITUCIONAL')).toBeNull();
  });
  it('05-B: escribir de nuevo el predeterminado cuenta como no modificado', () => {
    mountHarness();
    const dialog = open('INDICADORES');
    setField(dialog, 'rsiLower', '30');
    setField(dialog, 'rsiLower', '35');
    expect(within(dialog).queryByTestId('threshold-modified-rsiLower')).toBeNull();
    save(dialog);
    expect(latest?.config).toBeUndefined();
  });
  it('06-B: Cancelar y Escape no cambian la configuración y devuelven el foco', () => {
    mountHarness();
    let dialog = open('FUNDAMENTAL');
    setField(dialog, 'maxDebtToEquity', '1.5');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest?.config).toBeUndefined();
    expect(document.activeElement).toBe(screen.getByTestId('configure-FUNDAMENTAL'));
    dialog = open('FUNDAMENTAL');
    setField(dialog, 'maxDebtToEquity', '1.5');
    fireEvent.keyDown(field(dialog, 'maxDebtToEquity'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest?.config).toBeUndefined();
    expect(document.activeElement).toBe(screen.getByTestId('configure-FUNDAMENTAL'));
  });
});

describe('Proveedor compartido entre vistas (D7)', () => {
  it('un proveedor anidado reutiliza el estado del superior: la configuración sobrevive al desmontar la vista', () => {
    const view = render(<CoreThresholdsProvider><CoreThresholdsProvider><Harness /></CoreThresholdsProvider></CoreThresholdsProvider>);
    const dialog = open('INDICADORES');
    setField(dialog, 'rsiLower', '30');
    save(dialog);
    view.rerender(<CoreThresholdsProvider><span /></CoreThresholdsProvider>);
    view.rerender(<CoreThresholdsProvider><CoreThresholdsProvider><Harness /></CoreThresholdsProvider></CoreThresholdsProvider>);
    expect(latest?.config).toEqual({ INDICADORES: { rsiLower: 30 } });
    expect(screen.getByTestId('thresholds-modified-INDICADORES')).toBeDefined();
  });
  it('el diálogo se monta en <body> con descripción accesible', () => {
    mountHarness();
    const dialog = open('FUNDAMENTAL');
    expect(dialog.closest('[data-testid="confluence-panel"]')).toBeNull();
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('Se aplica al próximo análisis');
  });
});

describe('UMB-ED-04 límite de histórico de la aplicación', () => {
  it('280 velas caben en el histórico diario solicitado, descontando fines de semana y festivos', async () => {
    const { DAILY_HISTORY_DAYS } = await import('../screener/marketLoader');
    const weekdays = Math.floor(DAILY_HISTORY_DAYS * 5 / 7);
    const holidays = Math.ceil(DAILY_HISTORY_DAYS / 365 * 10); // ~10 festivos bursátiles en EE. UU. por año
    expect(weekdays - holidays).toBeGreaterThanOrEqual(UI_MAX_INDICATOR_BARS);
  });
});
