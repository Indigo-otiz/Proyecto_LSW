// VID-01 / VID-03 / VID-04: contraste WCAG 2.2 AA de los pares de color previstos, en ambos temas.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND_PALETTE, CHART_PALETTE, THEME_TOKENS, TOKEN_NAMES, resolveInitialTheme, type ThemeName, type TokenName } from '../tokens';

function channels(color: string): [number, number, number] {
  const hex = color.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as [number, number, number];
  throw new Error(`Color no opaco o no reconocido: ${color}`);
}
function luminance(color: string): number {
  const [r, g, b] = channels(color).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES: TokenName[] = ['bg', 'panel', 'raised'];
const TEXT_PAIRS: [TokenName, TokenName[]][] = [
  ['text', [...SURFACES, 'selected']],
  ['muted', [...SURFACES, 'selected']],
  ['subtle', SURFACES], // no se usa sobre durazno/selected
  ['brand', [...SURFACES, 'selected']],
  ['call', [...SURFACES, 'selected']],
  ['put', [...SURFACES, 'selected']],
  ['warning', [...SURFACES, 'selected']],
  ['error', [...SURFACES, 'selected']],
  ['gain', [...SURFACES, 'selected']],
  ['loss', [...SURFACES, 'selected']],
  ['unavailable', [...SURFACES, 'selected']],
  ['onBrand', ['brand']],
  ['onAction', ['action']],
];
const UI_PAIRS: [TokenName, TokenName[]][] = [
  ['control', SURFACES],
  ['focus', ['bg', 'panel']],
];

describe.each(['light', 'dark'] as ThemeName[])('tokens del tema %s', (theme) => {
  const t = THEME_TOKENS[theme];
  it.each(TEXT_PAIRS)('texto %s ≥ 4.5:1 sobre sus superficies', (fg, bgs) => {
    for (const bg of bgs) expect(contrast(t[fg], t[bg]), `${theme}: ${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
  it.each(UI_PAIRS)('borde/indicador %s ≥ 3:1', (fg, bgs) => {
    for (const bg of bgs) expect(contrast(t[fg], t[bg]), `${theme}: ${fg} sobre ${bg}`).toBeGreaterThanOrEqual(3);
  });
  it('las marcas de la gráfica necesarias para leerla son ≥ 3:1 sobre la superficie', () => {
    const p = CHART_PALETTE[theme];
    const marks = { axisText: p.axisText, up: p.up, down: p.down, spot: p.spot, support: p.support, resistance: p.resistance, strike: p.strike,
      breakeven: p.breakeven, mcMedian: p.mcMedian, mcEdge: p.mcEdge, ema20: p.ema20, ema50: p.ema50, ema200: p.ema200, bollinger: p.bollinger,
      markerClosed: p.markerClosed, markerAssigned: p.markerAssigned };
    for (const [name, color] of Object.entries(marks)) expect(contrast(color, t.panel), `${theme}: ${name}`).toBeGreaterThanOrEqual(3);
  });
  it('VID-04: los estados no usan el acento de marca', () => {
    for (const s of ['gain', 'error', 'warning', 'unavailable', 'loss'] as TokenName[]) {
      expect(t[s].toLowerCase()).not.toBe(t.brand.toLowerCase());
      expect(t[s].toLowerCase()).not.toBe(t.action.toLowerCase());
    }
  });
});

describe('paleta aprobada y reglas del tema claro', () => {
  it('el tema claro usa la paleta aprobada', () => {
    const light = THEME_TOKENS.light;
    expect([light.panel, light.bg, light.selected, light.action, light.text]).toEqual(
      [BRAND_PALETTE.white, BRAND_PALETTE.ivory, BRAND_PALETTE.peach, BRAND_PALETTE.orange, BRAND_PALETTE.charcoal]);
  });
  it('VID-03: el naranja de marca no es color de texto ni de borde de control en el tema claro', () => {
    const light = THEME_TOKENS.light;
    for (const role of ['text', 'muted', 'subtle', 'brand', 'control', 'focus'] as TokenName[]) {
      expect(light[role].toLowerCase()).not.toBe(BRAND_PALETTE.orange.toLowerCase());
    }
    expect(contrast(BRAND_PALETTE.orange, BRAND_PALETTE.white)).toBeLessThan(4.5); // por eso existe `action` aparte de `brand`
  });
  it('VID-02: resolución del tema inicial', () => {
    expect(resolveInitialTheme(null, false)).toBe('light');
    expect(resolveInitialTheme(null, true)).toBe('dark');
    expect(resolveInitialTheme('light', true)).toBe('light');
    expect(resolveInitialTheme('dark', false)).toBe('dark');
    expect(resolveInitialTheme('otro', false)).toBe('light');
  });
});

describe('index.css replica los tokens', () => {
  // jsdom no expone import.meta.url como file:; se resuelve desde el workspace o desde la raíz del monorepo.
  const cssPath = [join(process.cwd(), 'src/index.css'), join(process.cwd(), 'projects/frontend/options-ui/src/index.css')].find((p) => existsSync(p));
  const css = cssPath ? readFileSync(cssPath, 'utf8') : '';
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    expect(start, `bloque ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  };
  const rgb = (hex: string) => channels(hex).join(' ');
  it.each([[':root', 'light'], ['html.dark', 'dark']] as [string, ThemeName][])('%s coincide con THEME_TOKENS.%s', (selector, theme) => {
    const text = block(selector);
    for (const name of TOKEN_NAMES) {
      expect(text, `${selector} --ss-color-${name}`).toContain(`--ss-color-${name}: ${THEME_TOKENS[theme][name]};`);
      expect(text, `${selector} --ss-rgb-${name}`).toContain(`--ss-rgb-${name}: ${rgb(THEME_TOKENS[theme][name])};`);
    }
  });
});
