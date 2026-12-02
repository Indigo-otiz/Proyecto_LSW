// Tema de la gráfica (UI-1, opción A): la paleta sale de src/theme/tokens.ts según el tema activo de <html>.
// Solo presentación: cambiar de tema reaplica colores sobre las instancias existentes; no recalcula series ni datos.
import { useEffect, useState } from 'react';
import { CHART_PALETTE, currentTheme, type ChartPalette, type ThemeName } from '../../theme/tokens';

export type { ChartPalette };

/** Tema activo, observando la clase `dark` de `<html>` (la gestiona AppContext). Un único MutationObserver por consumidor. */
export function useThemeName(): ThemeName {
  const [theme, setTheme] = useState<ThemeName>(() => currentTheme());
  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return undefined;
    const root = document.documentElement;
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    setTheme(currentTheme());
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** Paleta de la gráfica para el tema activo. La referencia es estable mientras no cambie el tema. */
export function useChartPalette(): ChartPalette {
  return CHART_PALETTE[useThemeName()];
}
