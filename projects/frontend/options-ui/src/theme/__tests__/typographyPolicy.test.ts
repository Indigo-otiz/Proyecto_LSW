// VID-06: una sola familia (Inter) en el contenido propio. Comprobación estática acotada al código de la interfaz
// (sin pruebas); la fuente efectiva en canvas y navegador se revisa con las capturas del Change (decisión S3).
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import config from '../../../tailwind.config';
import { FONT_FAMILY_SANS } from '../tokens';

const root = [process.cwd(), join(process.cwd(), 'projects/frontend/options-ui')].find((p) => existsSync(join(p, 'index.html')))!;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

const files = sourceFiles(join(root, 'src')).map((path) => ({ path: relative(root, path), text: readFileSync(path, 'utf8') }));

describe('VID-06 · Inter uniforme en el contenido propio', () => {
  it('ningún componente ni estilo propio usa una familia monoespaciada', () => {
    const offenders = files.flatMap(({ path, text }) =>
      text.split('\n').flatMap((line, i) => (/\bfont-mono\b|monospace|ui-monospace|Consolas|Courier/.test(line) ? [`${path}:${i + 1}`] : [])));
    expect(offenders).toEqual([]);
  });

  it('Tailwind define `mono` con la misma pila que `sans` (los <code>, <pre> y <kbd> también usan Inter)', () => {
    const fontFamily = (config.theme?.extend as { fontFamily: Record<string, string[]> }).fontFamily;
    expect(fontFamily.sans[0]).toBe('"Inter Variable"');
    expect(fontFamily.mono).toEqual(fontFamily.sans);
  });

  it('la pila de la gráfica coincide con la de la interfaz', () => {
    const css = readFileSync(join(root, 'src/index.css'), 'utf8');
    expect(css).toContain("@import '@fontsource-variable/inter/wght.css'");
    expect(FONT_FAMILY_SANS.split(',')[0]!.trim()).toBe("'Inter Variable'");
  });

  it('las cifras de tablas y datos numéricos siguen usando números tabulares', () => {
    const css = readFileSync(join(root, 'src/index.css'), 'utf8');
    expect(css).toMatch(/td, th, dd, \[data-numeric\] \{ font-variant-numeric: tabular-nums; \}/);
  });
});
