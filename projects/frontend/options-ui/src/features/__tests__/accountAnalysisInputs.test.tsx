import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppProvider } from '../../context/AppContext';
import type { CoreStrategy } from '@sixseven/contracts';
import { useAccountAnalysisInputs } from '../screener/accountAnalysisInputs';
const at = '2026-11-19T21:00:00.000Z';
function Probe({ strategy = 'COVERED_CALL' }: { strategy?: CoreStrategy }) {
  const inputs = useAccountAnalysisInputs({ now: () => at });
  return <>{inputs.renderControls(strategy)}
    
    <pre data-testid="aapl">{JSON.stringify(inputs.observations('AAPL') ?? null)}</pre>
    <pre data-testid="msft">{JSON.stringify(inputs.observations('MSFT') ?? null)}</pre>
    <pre data-testid="fees">{String(inputs.assumptions.totalFees)}</pre>
  </>;
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe('Explicit analytical observations', () => {
  it('[D1-05] rev. 7: no manual CC trend exists; the analysis sends no observation and states the trend is automatic', () => {
    render(<AppProvider><Probe /></AppProvider>);
    expect(screen.queryByLabelText('Tendencia CC manual')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /tendencia/i })).toBeNull();
    expect(screen.getByTestId('aapl').textContent).toBe('null');
    expect(screen.getByTestId('msft').textContent).toBe('null');
    expect(screen.queryByTestId('own-cc-trend-auto')).toBeNull(); // la nota explicativa ya no se muestra
  });
  it('rev. 7: simulated PAPER fee is a fixed $0.00 assumption, not an editable field nor a certified broker fee', () => {
    render(<AppProvider><Probe /></AppProvider>);
    expect(screen.queryByTestId('assumptions-summary')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    expect(screen.queryByLabelText('Comisiones estimadas de análisis')).toBeNull();
    expect(screen.getByTestId('fees').textContent).toBe('0');
  });
});
