import type { Config } from 'tailwindcss';

const INTER_STACK = ['"Inter Variable"', 'Inter', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'];

function withAlpha(variable: string) {
  return `rgb(var(${variable}) / <alpha-value>)`;
}

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        'ss-bg': withAlpha('--ss-rgb-bg'),
        'ss-nav': withAlpha('--ss-rgb-nav'),
        'ss-panel': withAlpha('--ss-rgb-panel'),
        'ss-raised': withAlpha('--ss-rgb-raised'),
        'ss-brand': withAlpha('--ss-rgb-brand'),
        'ss-onBrand': withAlpha('--ss-rgb-onBrand'),
        'ss-text': withAlpha('--ss-rgb-text'),
        'ss-muted': withAlpha('--ss-rgb-muted'),
        'ss-subtle': withAlpha('--ss-rgb-subtle'),
        'ss-border': withAlpha('--ss-rgb-border'),
        'ss-call': withAlpha('--ss-rgb-call'),
        'ss-put': withAlpha('--ss-rgb-put'),
        'ss-warning': withAlpha('--ss-rgb-warning'),
        'ss-error': withAlpha('--ss-rgb-error'),
        'ss-gain': withAlpha('--ss-rgb-gain'),
        'ss-loss': withAlpha('--ss-rgb-loss'),
        // UI-1 (v2-bui-identidad-visual): roles nuevos.
        'ss-selected': withAlpha('--ss-rgb-selected'),
        'ss-control': withAlpha('--ss-rgb-control'),
        'ss-action': withAlpha('--ss-rgb-action'),
        'ss-onAction': withAlpha('--ss-rgb-onAction'),
        'ss-focus': withAlpha('--ss-rgb-focus'),
        'ss-unavailable': withAlpha('--ss-rgb-unavailable'),
        // Alias de clases ya usadas en main sin definición (no generaban CSS).
        'ss-accent': withAlpha('--ss-rgb-brand'),
        'ss-surface': withAlpha('--ss-rgb-panel'),
      },
      // VID-06: una sola familia. `mono` apunta a Inter para que <code>, <pre> y <kbd> (preflight de Tailwind) no usen una monoespaciada.
      fontFamily: {
        sans: INTER_STACK,
        mono: INTER_STACK,
      },
    },
  },
  plugins: [],
} satisfies Config;
