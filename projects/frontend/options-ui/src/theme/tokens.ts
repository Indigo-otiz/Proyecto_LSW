// Identidad visual de SIXSEVEN (B-UI · UI-1, Change v2-bui-identidad-visual).
// Fuente única de los valores de color: `src/index.css` los replica como variables CSS y la prueba
// `tokens.contrast.test.ts` comprueba que coinciden y que cada par de uso cumple WCAG 2.2 AA.
// Solo presentación: ningún valor de este archivo interviene en cálculos ni en datos.

export type ThemeName = 'light' | 'dark';

/** Paleta aprobada (tema claro). */
export const BRAND_PALETTE = {
  white: '#FFFFFF',
  ivory: '#FFF2E2',
  peach: '#FFD9B5',
  orange: '#FF7F11',
  charcoal: '#1C1C1C',
} as const;

export const TOKEN_NAMES = [
  'bg', 'nav', 'panel', 'raised', 'selected',
  'text', 'muted', 'subtle',
  'border', 'control',
  'brand', 'onBrand', 'action', 'onAction', 'focus',
  'call', 'put', 'warning', 'error', 'gain', 'loss', 'unavailable',
] as const;
export type TokenName = (typeof TOKEN_NAMES)[number];

export const THEME_TOKENS: Record<ThemeName, Record<TokenName, string>> = {
  light: {
    bg: BRAND_PALETTE.ivory,
    nav: BRAND_PALETTE.white,
    panel: BRAND_PALETTE.white,
    raised: BRAND_PALETTE.ivory,
    selected: BRAND_PALETTE.peach,
    text: BRAND_PALETTE.charcoal,
    muted: '#4A4A4A',
    subtle: '#6B6B6B',
    border: '#E6DDD2',
    control: '#8A8A8A',
    brand: '#A84300',
    onBrand: BRAND_PALETTE.white,
    action: BRAND_PALETTE.orange,
    onAction: BRAND_PALETTE.charcoal,
    focus: '#A84300',
    call: '#1D4ED8',
    put: '#6D28D9',
    warning: '#92400E',
    error: '#B91C1C',
    gain: '#166534',
    loss: '#B91C1C',
    unavailable: '#57534E',
  },
  dark: {
    bg: '#121212',
    nav: BRAND_PALETTE.charcoal,
    panel: BRAND_PALETTE.charcoal,
    raised: '#262626',
    selected: '#3D2B1B',
    text: BRAND_PALETTE.ivory,
    muted: '#C9C2BA',
    subtle: '#9A938C',
    border: '#333333',
    control: '#77716B',
    brand: BRAND_PALETTE.orange,
    onBrand: BRAND_PALETTE.charcoal,
    action: BRAND_PALETTE.orange,
    onAction: BRAND_PALETTE.charcoal,
    focus: BRAND_PALETTE.peach,
    call: '#60A5FA',
    put: '#C4B5FD',
    warning: '#FACC15',
    error: '#FB7185',
    gain: '#4ADE80',
    loss: '#FB7185',
    unavailable: '#C9C2BA',
  },
};

/** Paleta de series de la gráfica: mismos significados en ambos temas (velas, S/R y P&L en verde/rojo). */
export interface ChartPalette {
  axisText: string;
  grid: string;
  up: string;
  down: string;
  spot: string;
  support: string;
  resistance: string;
  strike: string;
  breakeven: string;
  pnlProfit: string;
  pnlRisk: string;
  mcMedian: string;
  mcEdge: string;
  mcPath: string;
  mcFill: string;
  ema20: string;
  ema50: string;
  ema200: string;
  bollinger: string;
  markerClosed: string;
  markerAssigned: string;
}

export const CHART_PALETTE: Record<ThemeName, ChartPalette> = {
  light: {
    axisText: THEME_TOKENS.light.subtle,
    grid: '#EFE8DF',
    up: THEME_TOKENS.light.gain,
    down: THEME_TOKENS.light.loss,
    spot: THEME_TOKENS.light.text,
    support: THEME_TOKENS.light.gain,
    resistance: THEME_TOKENS.light.loss,
    strike: '#1D4ED8',
    breakeven: THEME_TOKENS.light.muted,
    pnlProfit: THEME_TOKENS.light.gain,
    pnlRisk: THEME_TOKENS.light.loss,
    mcMedian: '#6D28D9',
    mcEdge: '#7C3AED',
    mcPath: 'rgba(124, 58, 237, 0.45)',
    mcFill: 'rgba(124, 58, 237, 0.14)',
    ema20: '#0E7490',
    ema50: '#B45309',
    ema200: '#BE185D',
    bollinger: '#78716C',
    markerClosed: '#A16207',
    markerAssigned: '#C2410C',
  },
  dark: {
    axisText: THEME_TOKENS.dark.subtle,
    grid: '#2A2A2A',
    up: THEME_TOKENS.dark.gain,
    down: THEME_TOKENS.dark.loss,
    spot: THEME_TOKENS.dark.text,
    support: THEME_TOKENS.dark.gain,
    resistance: THEME_TOKENS.dark.loss,
    strike: '#60A5FA',
    breakeven: THEME_TOKENS.dark.muted,
    pnlProfit: THEME_TOKENS.dark.gain,
    pnlRisk: THEME_TOKENS.dark.loss,
    mcMedian: '#C4B5FD',
    mcEdge: '#A78BFA',
    mcPath: 'rgba(167, 139, 250, 0.45)',
    mcFill: 'rgba(167, 139, 250, 0.16)',
    ema20: '#22D3EE',
    ema50: '#FBBF24',
    ema200: '#F472B6',
    bollinger: '#A8A29E',
    markerClosed: '#FACC15',
    markerAssigned: '#FB923C',
  },
};

/** Tema activo según la clase de `<html>` (la misma que gestiona AppContext). */
export function currentTheme(): ThemeName {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

/** VID-06: familia única de la interfaz (la misma pila que `fontFamily.sans` de Tailwind y `body` en index.css). */
export const INTER_FONT_FACE = 'Inter Variable';
export const FONT_FAMILY_SANS = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', sans-serif";

export function chartPalette(theme: ThemeName = currentTheme()): ChartPalette {
  return CHART_PALETTE[theme];
}

/** Resolución del tema inicial (VID-02): elección guardada → preferencia del sistema → claro. */
export const THEME_STORAGE_KEY = 'sixseven_theme';
export function resolveInitialTheme(saved: string | null, prefersDark: boolean): ThemeName {
  if (saved === 'light' || saved === 'dark') return saved;
  return prefersDark ? 'dark' : 'light';
}
