// v2-bui-pantalla-acceso (ACX-01…10, VID-03 delta): acceso con el arte aprobado. Sin red ni cuentas reales: el cliente
// de API se sustituye con dobles y la ventana con un matchMedia controlable.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const build = vi.hoisted(() => ({ dev: true }));
vi.mock('../../services/buildMode', () => ({ isDevBuild: () => build.dev }));
vi.mock('../../screens/AnalysisView', () => ({ AnalysisView: () => <div>VISTA-ANALISIS</div> }));
vi.mock('../../screens/ConnectionsView', () => ({ ConnectionsView: () => <div>VISTA-CONEXIONES</div> }));
vi.mock('../../screens/OrdersView', () => ({ OrdersView: () => <div /> }));
vi.mock('../../screens/AccessView', () => ({ AccessView: () => <div /> }));
vi.mock('../../screens/WatchlistView', () => ({ WatchlistView: () => <div /> }));
vi.mock('../../screens/ChainView', () => ({ ChainView: () => <div /> }));

import { App } from '../../App';
import { AppProvider } from '../../context/AppContext';
import { AuthScreen } from '../../screens/AuthScreen';
import { LoginVisual } from '../../components/auth/LoginVisual';
import { PwaStatus } from '../../components/PwaStatus';
import { defaultApiClient } from '../../services/api';
import * as api from '../../services/api';
import { FONT_FAMILY_SANS } from '../../theme/tokens';

const root = [process.cwd(), join(process.cwd(), 'projects/frontend/options-ui')].find((p) => existsSync(join(p, 'index.html')))!;
const repo = join(root, '../../..');

// ── matchMedia controlable ───────────────────────────────────────────────────────────────────────────────────────────
const media = { desktop: true, reduced: false };
const listeners = new Set<() => void>();
const matches = (q: string) => (q.includes('min-width: 1024px') ? media.desktop : q.includes('prefers-reduced-motion: reduce') ? media.reduced : false);
const setMedia = (next: Partial<typeof media>) => act(() => { Object.assign(media, next); listeners.forEach((l) => l()); });

beforeEach(() => {
  build.dev = true;
  Object.assign(media, { desktop: true, reduced: false });
  listeners.clear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return matches(query); }, media: query,
    addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
  }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const svg = () => screen.getByTestId('login-visual').querySelector('svg.ss-root')!;
const pauseButton = () => screen.queryByRole('button', { name: /animación/ });

describe('ACX-03 · recursos aprobados con bytes exactos', () => {
  const manifest: Array<[string, string]> = [
    ['projects/frontend/options-ui/src/components/auth/approved/SixsevenLoginAnimation.tsx', '58B265F7F110A72DD70B458F95DAB778EDF29E6A010AE6B3E2F4EC7737C380CE'],
    ['projects/frontend/options-ui/src/components/auth/approved/sixseven-login-animation.css', 'F257043E0EE60F0F2C0E0EC6339BE36DA12F51D8880130CBEEB8B1325925A61F'],
    ['projects/frontend/options-ui/src/components/auth/approved/sixseven-login-animated.svg', '80D082B6B536393B0B7428061EE479C227348C789121D695C23F941211373764'],
    ['projects/frontend/options-ui/src/components/auth/approved/sixseven-login-static.svg', '1BCDBD9CF0EA3BAA6011EAFDB2F98991886E2E3890BA7C1FA5C913C7CD28B3CC'],
    ['docs/ux/login-approved/preview.html', '9106059C610760859516A4DA0933CC2C5CE080D9057D2001600876CCE40CDFC7'],
    ['docs/ux/login-approved/INTEGRACION.md', '2484B60C4BE8879FF4E58A4DC83A1AF94B659E5C271C2EEC1DB7ABA9A5CD9DAE'],
  ];
  it.each(manifest)('%s conserva su SHA-256 aprobado', (path, sha) => {
    expect(createHash('sha256').update(readFileSync(join(repo, path))).digest('hex').toUpperCase()).toBe(sha);
  });
  it('approved/ contiene solo los cuatro originales y la app no importa preview ni guía', () => {
    expect(readdirSync(join(root, 'src/components/auth/approved')).sort()).toEqual(
      ['SixsevenLoginAnimation.tsx', 'sixseven-login-animated.svg', 'sixseven-login-animation.css', 'sixseven-login-static.svg']);
    const visual = readFileSync(join(root, 'src/components/auth/LoginVisual.tsx'), 'utf8');
    expect(visual).toContain("from './approved/SixsevenLoginAnimation'");
    expect(visual).not.toMatch(/preview\.html|INTEGRACION|\.svg['"]/);
  });
  it('el recurso no descarga dependencias externas ni llama APIs', () => {
    for (const f of ['SixsevenLoginAnimation.tsx', 'sixseven-login-animation.css']) {
      const text = readFileSync(join(root, 'src/components/auth/approved', f), 'utf8');
      expect(text, f).not.toMatch(/https?:\/\/|fetch\(|@import|url\((?!#)/);
    }
  });
});

describe('ACX-04 · pausa real sobre la misma instancia', () => {
  it('pausar y reanudar con teclado congela y continúa la animación sin remontar el SVG', () => {
    render(<LoginVisual />);
    const art = svg();
    const button = pauseButton()!;
    expect(button.textContent).toBe('Pausar animación');
    button.focus();
    fireEvent.click(button); // Enter/Espacio sobre un <button> nativo emiten click
    expect(screen.getByTestId('login-visual').getAttribute('data-paused')).toBe('true');
    expect(button.textContent).toBe('Reanudar animación');
    expect(document.activeElement).toBe(button);
    expect(svg()).toBe(art);
    expect(art.classList.contains('ss-static')).toBe(false); // la pausa no es la versión estática
    fireEvent.click(button);
    expect(screen.getByTestId('login-visual').getAttribute('data-paused')).toBe('false');
    expect(button.textContent).toBe('Pausar animación');
    expect(svg()).toBe(art);
  });
  it('la regla de pausa usa animation-play-state sobre el SVG y sus descendientes', () => {
    const css = readFileSync(join(root, 'src/components/auth/login-visual.css'), 'utf8');
    expect(css).toMatch(/\[data-paused='true'\] \.ss-root,\s*\.login-visual\[data-paused='true'\] \.ss-root \*\s*\{\s*animation-play-state: paused !important;/);
  });
  it('el control de pausa queda fuera de la región oculta y el dibujo es decorativo', () => {
    render(<LoginVisual />);
    expect(pauseButton()!.closest('[aria-hidden="true"]')).toBeNull();
    expect(svg().closest('[aria-hidden="true"]')).not.toBeNull();
    expect(svg().getAttribute('focusable')).toBe('false');
  });
});

describe('ACX-04 · pausa estable ante cambios ajenos al visual', () => {
  it('con la animación pausada, cambiar el tema o un campo no la reinicia ni la sustituye', () => {
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    const art = svg();
    fireEvent.click(pauseButton()!);
    act(() => { document.documentElement.classList.toggle('dark'); });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'a@x.com' } });
    expect(screen.getByTestId('login-visual').getAttribute('data-paused')).toBe('true');
    expect(pauseButton()!.textContent).toBe('Reanudar animación');
    expect(svg()).toBe(art);
    act(() => { document.documentElement.classList.remove('dark'); });
  });
});

describe('ACX-05 · movimiento reducido y estática móvil', () => {
  it('con movimiento reducido no se ofrece reanudar y el CSS original deja la escena estática', () => {
    media.reduced = true;
    render(<LoginVisual />);
    expect(pauseButton()).toBeNull();
    const css = readFileSync(join(root, 'src/components/auth/approved/sixseven-login-animation.css'), 'utf8');
    expect(css).toContain('@media (prefers-reduced-motion:no-preference)');
  });
  it('en móvil usa animated=false (escena estática completa) y no muestra control', () => {
    media.desktop = false;
    render(<LoginVisual />);
    expect(svg().classList.contains('ss-static')).toBe(true);
    expect(pauseButton()).toBeNull();
  });
  it('si la preferencia cambia durante la sesión, el control se adapta sin remontar el dibujo', () => {
    render(<LoginVisual />);
    const art = svg();
    expect(pauseButton()).not.toBeNull();
    setMedia({ reduced: true });
    expect(pauseButton()).toBeNull();
    setMedia({ reduced: false, desktop: false });
    expect(svg()).toBe(art);
    expect(art.classList.contains('ss-static')).toBe(true);
  });
  it('la fuente efectiva del dibujo es la pila local de Inter, aplicada desde el contenedor', () => {
    render(<LoginVisual />);
    expect(screen.getByTestId('login-visual').style.getPropertyValue('--login-visual-font')).toBe(FONT_FAMILY_SANS);
    expect(readFileSync(join(root, 'src/components/auth/login-visual.css'), 'utf8')).toMatch(/\.login-visual \.ss-root text \{\s*font-family: var\(--login-visual-font\);/);
  });
});

describe('ACX-01 / ACX-10 · composición, orden y teclado', () => {
  const renderAuth = () => render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
  it('el formulario va antes que el visual en el orden del documento, en una sola instancia', () => {
    renderAuth();
    const main = screen.getByRole('main');
    const visual = screen.getByTestId('login-visual');
    expect(main.compareDocumentPosition(visual) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(visual.className).toContain('lg:order-1');
    expect(main.className).toContain('lg:order-2');
    expect(document.querySelectorAll('form')).toHaveLength(1);
    expect(document.querySelectorAll('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')).toHaveLength(0);
  });
  it('cambiar de ancho no duplica campos ni pierde lo escrito', () => {
    renderAuth();
    const email = screen.getByLabelText('Correo') as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'a@x.com' } });
    setMedia({ desktop: false });
    expect(screen.getByLabelText('Correo')).toBe(email);
    expect(email.value).toBe('a@x.com');
    setMedia({ desktop: true });
    expect((screen.getByLabelText('Correo') as HTMLInputElement).value).toBe('a@x.com');
  });
  it('pestañas accesibles: selección, panel y flechas del teclado', () => {
    renderAuth();
    const login = screen.getByRole('tab', { name: 'Iniciar sesión' });
    const register = screen.getByRole('tab', { name: 'Crear cuenta' });
    expect(login.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(login.id);
    fireEvent.keyDown(login, { key: 'ArrowRight' });
    expect(register.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(register);
    expect(screen.getByLabelText('Contraseña').getAttribute('minLength')).toBe('8');
    expect(screen.getByLabelText('Contraseña').getAttribute('aria-describedby')).toBeTruthy();
  });
  it('un rechazo del servidor se anuncia como alerta y queda en el flujo', async () => {
    vi.spyOn(defaultApiClient, 'loginUser').mockResolvedValue({ success: false, message: 'Credenciales no válidas' } as never);
    render(<App initialAuthenticated={false} />);
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'a@x.com' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'pw-sintetica' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Credenciales no válidas');
    setMedia({ desktop: false });
    expect(screen.getByRole('alert').textContent).toContain('Credenciales no válidas'); // un cambio visual no borra el error
  });
});

describe('ACX-02 / ACX-06 · el visual no toca cuentas, red ni sesión', () => {
  it('montar, pausar, reanudar y adaptar el visual no hace solicitudes ni llama al cliente de API', () => {
    const calls = (['loginUser', 'registerUser', 'seedDemoAccounts', 'getAccountBalances', 'getOrders'] as const)
      .map((m) => vi.spyOn(defaultApiClient, m as never));
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    const before = vi.mocked(fetch).mock.calls.length;
    const button = pauseButton()!;
    fireEvent.click(button);
    fireEvent.click(button);
    setMedia({ desktop: false });
    setMedia({ reduced: true, desktop: true });
    expect(vi.mocked(fetch).mock.calls.length).toBe(before);
    for (const c of calls) expect(c).not.toHaveBeenCalled();
  });
  it('la entrada educativa conserva su recorrido', async () => {
    render(<App initialAuthenticated={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Analizar sin cuenta' }));
    await screen.findByText('VISTA-ANALISIS');
  });
});

describe('ACX-07 · avisos y diagnóstico de desarrollo', () => {
  it('en desarrollo el editor de endpoint está plegado y montarlo no cambia el override', () => {
    const override = vi.spyOn(api, 'setApiBaseUrlOverride');
    const stored = localStorage.getItem('SIXSEVEN_API_URL');
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    const details = screen.getByTestId('dev-connection-diagnostics') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(override).not.toHaveBeenCalled();
    expect(localStorage.getItem('SIXSEVEN_API_URL')).toBe(stored);
  });
  it('en producción no se muestra el editor de endpoint', () => {
    build.dev = false;
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    expect(screen.queryByTestId('dev-connection-diagnostics')).toBeNull();
    expect(screen.queryByText('Cambiar endpoint')).toBeNull();
  });
  it('el acceso no repite la banda «Con conexión», pero sí el aviso sin conexión; las vistas autenticadas no cambian', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const a = render(<PwaStatus context="access" />);
    expect(a.container.textContent).toBe('');
    a.unmount();
    const b = render(<PwaStatus />);
    expect(b.container.textContent).toContain('Con conexión');
    b.unmount();
    online.mockReturnValue(false);
    render(<PwaStatus context="access" />);
    expect(screen.getByRole('status').textContent).toContain('Sin conexión');
  });
  it('los textos del acceso no prometen éxito bilateral, hashes ni creación de cuentas broker', () => {
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    fireEvent.click(screen.getByRole('tab', { name: 'Crear cuenta' }));
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/scrypt|hash|concurrentemente|Bilateral|Clean Architecture|Laboratorio|SIXSEVEN v2/);
  });
});

describe('ACX-07 · resultado del registro sin reinterpretar (R3 sigue abierto)', () => {
  it('el mensaje operativo devuelto por el registro se muestra tal cual y se vuelve al inicio de sesión', async () => {
    vi.spyOn(defaultApiClient, 'registerUser').mockResolvedValue({ success: true, message: 'MENSAJE-OPERATIVO-DEL-CONTRATO' } as never);
    render(<App initialAuthenticated={false} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Crear cuenta' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Equipo' } });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'a@x.com' } });
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'pw-sintetica' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }));
    expect((await screen.findByRole('status')).textContent).toContain('MENSAJE-OPERATIVO-DEL-CONTRATO');
    expect(defaultApiClient.registerUser).toHaveBeenCalledWith('a@x.com', 'pw-sintetica', 'Equipo');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Iniciar sesión' }).getAttribute('aria-selected')).toBe('true'));
  });
});

describe('VID-03 delta / ACX-08 · alcance de la excepción de contraste', () => {
  it('solo approved/ contiene colores literales; contenedor, formulario y pausa usan tokens del tema', () => {
    for (const f of ['src/components/auth/LoginVisual.tsx', 'src/components/auth/login-visual.css', 'src/screens/AuthScreen.tsx']) {
      expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });
  it('formulario, pestañas y pausa no heredan la excepción por un ancestro oculto', () => {
    render(<AppProvider initialAuthenticated={false}><AuthScreen /></AppProvider>);
    for (const el of [screen.getByRole('main'), pauseButton()!, ...screen.getAllByRole('tab')]) {
      expect(el.closest('[aria-hidden="true"]')).toBeNull();
    }
    expect(pauseButton()!.className).toMatch(/\btext-ss-text\b/);
    expect(pauseButton()!.className).toMatch(/\bbg-ss-panel\b/);
  });
});
