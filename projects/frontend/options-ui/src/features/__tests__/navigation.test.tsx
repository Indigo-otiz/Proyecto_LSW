// v2-bui-navegacion-clara (NAV-01…05, NAV-07, NAV-08): navegación manual con vistas dobles instrumentadas. Sin red ni
// cuentas reales: fetch y matchMedia son dobles controlados.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mounts = vi.hoisted(() => ({ analysis: 0, chain: 0, orders: 0, props: [] as Array<Record<string, unknown>> }));
vi.mock('../../screens/AnalysisView', () => ({
  AnalysisView: (props: Record<string, unknown>) => {
    const [note, setNote] = useState('');
    React.useEffect(() => { mounts.analysis += 1; }, []);
    mounts.props.push(props);
    return <div data-testid="vista-analysis">
      <span data-testid="initial-mode">{String(props.initialMode)}</span>
      <span data-testid="initial-option">{String((props.initialOption as { symbol?: string } | null)?.symbol ?? '')}</span>
      <span data-testid="initial-spot">{String(props.initialSpot)}</span>
      <label>Nota de la mesa<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button type="button" onClick={() => (props.onNavigateToOrders as () => void)()}>Continuar a Orden</button>
    </div>;
  },
}));
vi.mock('../../screens/ChainView', () => ({
  ChainView: (props: Record<string, (o: unknown, s: number) => void>) => {
    React.useEffect(() => { mounts.chain += 1; }, []);
    const opt = { symbol: 'AAPL261218P00100000' };
    return <div data-testid="vista-chain">
      <button type="button" onClick={() => props.onSelectOptionForEvaluation!(opt, 101.5)}>Evaluar</button>
      <button type="button" onClick={() => props.onSelectOptionForOrder!(opt, 101.5)}>Operar</button>
    </div>;
  },
}));
vi.mock('../../screens/OrdersView', () => ({ OrdersView: () => { React.useEffect(() => { mounts.orders += 1; }, []); return <div data-testid="vista-orders" />; } }));
vi.mock('../../screens/AccessView', () => ({ AccessView: () => <div data-testid="vista-access" /> }));
vi.mock('../../screens/WatchlistView', () => ({ WatchlistView: () => <div data-testid="vista-watchlist" /> }));
vi.mock('../../screens/PortfolioView', () => ({ PortfolioView: () => <div data-testid="vista-portfolio" /> }));
vi.mock('../../screens/ConnectionsView', () => ({ ConnectionsView: () => <div data-testid="vista-connections" /> }));

import { App } from '../../App';
import { defaultApiClient } from '../../services/api';

const media = { desktop: true };
const listeners = new Set<() => void>();
const setMedia = (desktop: boolean) => act(() => { media.desktop = desktop; listeners.forEach((l) => l()); });

beforeEach(() => {
  Object.assign(mounts, { analysis: 0, chain: 0, orders: 0, props: [] });
  media.desktop = true;
  listeners.clear();
  localStorage.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return /min-width: (768|1024)px/.test(query) ? media.desktop : false; }, media: query,
    addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
  }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.style.overflow = ''; });

const enterEducational = async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'Analizar sin cuenta' }));
  await screen.findByTestId('vista-analysis');
};
const desktopNav = () => screen.getByTestId('nav-desktop');
const toggle = () => within(desktopNav()).getByRole('button', { name: /(Contraer|Expandir) menú/ });
const NAMES = ['Mi cuenta', 'Mis listas', 'Cadena de Opciones', 'Estrategias', 'Mis órdenes', 'Mi cartera', 'Conexiones'];
const IDS = ['access', 'watchlist', 'chain', 'analysis', 'orders', 'portfolio', 'connections'];

describe('NAV-01 · marca y destinos estables', () => {
  it('siete destinos con los nombres aprobados y los mismos IDs, sin badges ni subtítulo Workspace', async () => {
    await enterEducational();
    const nav = within(desktopNav()).getByRole('navigation', { name: 'Navegación principal' });
    const buttons = within(nav).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(NAMES);
    expect(buttons.map((b) => b.getAttribute('data-nav-id'))).toEqual(IDS);
    const text = desktopNav().textContent ?? '';
    expect(text).toContain('SIXSEVEN');
    expect(text).not.toMatch(/Workspace|Lab|\bPG\b|MDB|Watch|Datos|Quant|ARMADO|OK\b/);
    for (const [i, id] of IDS.entries()) {
      fireEvent.click(within(nav).getAllByRole('button')[i]!);
      expect(screen.getByTestId(`vista-${id}`)).toBeDefined();
      expect(within(nav).getAllByRole('button')[i]!.getAttribute('aria-current')).toBe('page');
    }
  });
  it('en el rail los destinos conservan nombre accesible, destino actual e iconos SVG decorativos', async () => {
    await enterEducational();
    fireEvent.click(toggle());
    const nav = within(desktopNav()).getByRole('navigation', { name: 'Navegación principal' });
    for (const name of NAMES) expect(within(nav).getByRole('button', { name })).toBeDefined();
    expect(within(nav).getByRole('button', { name: 'Estrategias' }).getAttribute('aria-current')).toBe('page');
    for (const svg of within(nav).getAllByRole('button').map((b) => b.querySelector('svg')!)) expect(svg.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('NAV-02 · expansión solo manual', () => {
  it('el botón alterna expandido/rail con aria-expanded y conserva el foco', async () => {
    await enterEducational();
    const button = toggle();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('Contraer menú');
    button.focus();
    fireEvent.click(button);
    expect(desktopNav().getAttribute('data-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('Expandir menú');
    expect(document.activeElement).toBe(toggle());
    fireEvent.click(toggle());
    expect(desktopNav().getAttribute('data-expanded')).toBe('true');
  });
  it('hover, foco o tiempo no cambian la expansión', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await enterEducational();
      fireEvent.click(toggle());
      const rail = desktopNav();
      fireEvent.mouseEnter(rail); fireEvent.mouseOver(rail); fireEvent.mouseMove(rail, { clientX: 1 });
      within(rail).getByRole('button', { name: 'Mis listas' }).focus();
      fireEvent.focus(within(rail).getByRole('button', { name: 'Mis listas' }));
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(desktopNav().getAttribute('data-expanded')).toBe('false');
    } finally { vi.useRealTimers(); }
  });
});

describe('NAV-03 · elección solo en memoria', () => {
  it('se conserva al cambiar de destino y tema, sin escribir almacenamiento; una nueva entrada empieza expandida', async () => {
    await enterEducational();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.click(toggle());
    fireEvent.click(within(desktopNav()).getByRole('button', { name: 'Mis órdenes' }));
    expect(setItem).not.toHaveBeenCalled(); // el menú no persiste nada
    fireEvent.click(screen.getByRole('button', { name: /Cambiar a tema/ }));
    expect(desktopNav().getAttribute('data-expanded')).toBe('false');
    expect(setItem.mock.calls.map(([k]) => k)).toEqual(['sixseven_theme']); // solo el tema, como antes
    expect(window.location.search + window.location.hash).toBe('');
    fireEvent.click(screen.getByTitle('Cerrar Sesión Contable'));
    fireEvent.click(await screen.findByRole('button', { name: 'Analizar sin cuenta' }));
    await screen.findByTestId('nav-desktop'); // la vista activa previa se conserva como antes; el menú vuelve a expandido
    expect(desktopNav().getAttribute('data-expanded')).toBe('true');
  });
});

describe('NAV-05 · continuidad del contenido', () => {
  it('alternar el menú y el drawer no remonta la vista ni pierde lo escrito', async () => {
    await enterEducational();
    const input = screen.getByLabelText('Nota de la mesa') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'CSP AAPL 100' } });
    fireEvent.click(toggle()); fireEvent.click(toggle());
    setMedia(false);
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar menú' }));
    setMedia(true);
    expect(screen.getByLabelText('Nota de la mesa')).toBe(input);
    expect(input.value).toBe('CSP AAPL 100');
    expect(mounts.analysis).toBe(1);
  });
  it('Evaluar → Modo 2 y Operar → Mesa conservan contrato y spot; el menú no cambia la pestaña inicial', async () => {
    await enterEducational();
    fireEvent.click(within(desktopNav()).getByRole('button', { name: 'Cadena de Opciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Evaluar' }));
    expect(screen.getByTestId('initial-mode').textContent).toBe('mode2');
    expect(screen.getByTestId('initial-option').textContent).toBe('AAPL261218P00100000');
    expect(screen.getByTestId('initial-spot').textContent).toBe('101.5');
    fireEvent.click(toggle());
    expect(screen.getByTestId('initial-mode').textContent).toBe('mode2');
    fireEvent.click(within(desktopNav()).getByRole('button', { name: 'Cadena de Opciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Operar' }));
    expect(screen.getByTestId('initial-mode').textContent).toBe('trading');
    fireEvent.click(screen.getByRole('button', { name: 'Continuar a Orden' }));
    expect(screen.getByTestId('vista-orders')).toBeDefined();
  });
  it('los controles del menú no llaman a la API ni hacen solicitudes', async () => {
    await enterEducational();
    const spies = (['loginUser', 'getOrders', 'getAccountBalances', 'seedDemoAccounts'] as const).map((m) => vi.spyOn(defaultApiClient, m as never));
    const before = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(toggle()); fireEvent.click(toggle());
    fireEvent.click(within(desktopNav()).getByRole('button', { name: 'Información de la sesión' }));
    setMedia(false);
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(vi.mocked(fetch).mock.calls.length).toBe(before);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('NAV-04 · drawer móvil modal', () => {
  it('abre con foco dentro, fondo inerte y scroll bloqueado; Escape cierra y devuelve el foco', async () => {
    media.desktop = false;
    await enterEducational();
    expect(screen.queryByTestId('nav-desktop')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Menú' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Menú' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByTestId('app-content').hasAttribute('inert')).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('app-content').hasAttribute('inert')).toBe(false);
    expect(document.body.style.overflow).toBe('');
    expect(document.activeElement).toBe(trigger);
  });
  it('Tab y Shift+Tab quedan dentro del drawer', async () => {
    media.desktop = false;
    await enterEducational();
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    const dialog = screen.getByRole('dialog');
    const focusables = within(dialog).getAllByRole('button');
    focusables.at(-1)!.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(focusables.at(-1));
  });
  it('elegir un destino navega, cierra el drawer y devuelve el foco al disparador', async () => {
    media.desktop = false;
    await enterEducational();
    const trigger = screen.getByRole('button', { name: 'Menú' });
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mis listas' }));
    expect(screen.getByTestId('vista-watchlist')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('al pasar a escritorio con el drawer abierto se limpia el modal y el foco va al botón del menú; al volver empieza cerrado', async () => {
    media.desktop = false;
    await enterEducational();
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    setMedia(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('app-content').hasAttribute('inert')).toBe(false);
    expect(document.body.style.overflow).toBe('');
    expect(document.activeElement).toBe(toggle());
    fireEvent.click(toggle()); // elección de escritorio: rail
    setMedia(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    setMedia(true);
    expect(desktopNav().getAttribute('data-expanded')).toBe('false'); // la elección se mantiene en memoria
  });
});

describe('NAV-07 / NAV-08 · avisos y detalle de la sesión', () => {
  it('la información de la sesión es un control explícito y no promete transmisión ni salud', async () => {
    await enterEducational();
    const button = within(desktopNav()).getByRole('button', { name: 'Información de la sesión' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    const info = screen.getByTestId('session-info');
    expect(info.textContent).toContain('Sin bloqueo');
    expect(info.textContent).toContain('este panel no la comprueba ni la habilita');
    expect(info.textContent).not.toMatch(/ARMADO|OK\b|conectado|verificad/i);
    fireEvent.click(toggle()); // en el rail sigue disponible
    expect(within(desktopNav()).getByRole('button', { name: 'Información de la sesión' })).toBeDefined();
  });
  it('el aviso de sesión educativa sigue visible con el menú contraído o el drawer cerrado', async () => {
    await enterEducational();
    fireEvent.click(toggle());
    expect(screen.getByText(/Sesión educativa sin cuenta/)).toBeDefined();
    setMedia(false);
    expect(screen.getByText(/Sesión educativa sin cuenta/)).toBeDefined();
  });
});
