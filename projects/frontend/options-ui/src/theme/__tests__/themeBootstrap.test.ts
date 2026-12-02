// VID-02 (tema antes del primer pintado) y VID-05 (tipografía sin terceros; fuente en el shell de la PWA).
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicShellPwa } from '../../../pwa-build';

const root = [process.cwd(), join(process.cwd(), 'projects/frontend/options-ui')].find((p) => existsSync(join(p, 'index.html')))!;
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const indexCss = readFileSync(join(root, 'src/index.css'), 'utf8');

/** Ejecuta el script en línea de index.html con almacenamiento y preferencia del sistema simulados. */
function bootTheme(saved: string | null, prefersDark: boolean): string[] {
  const script = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  expect(script, 'script de tema en index.html').toBeTruthy();
  const classes = new Set<string>();
  vm.runInNewContext(script!, {
    localStorage: { getItem: (k: string) => (k === 'sixseven_theme' ? saved : null) },
    window: { matchMedia: (q: string) => ({ matches: q.includes('dark') && prefersDark }) },
    document: { documentElement: { classList: { add: (c: string) => classes.add(c) } } },
  });
  return [...classes];
}

describe('VID-02: tema antes del primer pintado', () => {
  it('sin elección guardada ni preferencia del sistema → claro', () => expect(bootTheme(null, false)).toEqual(['light']));
  it('preferencia oscura del sistema → oscuro', () => expect(bootTheme(null, true)).toEqual(['dark']));
  it('la elección guardada manda sobre el sistema', () => {
    expect(bootTheme('light', true)).toEqual(['light']);
    expect(bootTheme('dark', false)).toEqual(['dark']);
  });
  it('index.html ya no fija el tema oscuro', () => expect(indexHtml).not.toMatch(/<html[^>]*class="dark"/));
});

describe('VID-05: tipografía servida por la propia aplicación', () => {
  it('ni index.html ni index.css cargan fuentes u hojas de estilo de terceros', () => {
    expect(indexHtml).not.toMatch(/https?:\/\//);
    expect(indexCss).not.toMatch(/https?:\/\//);
    expect(indexCss).toContain("@import '@fontsource-variable/inter/wght.css';");
  });
  it('los archivos .woff2 del build entran en el shell público de la PWA', () => {
    const plugin = publicShellPwa() as unknown as { generateBundle: (this: { emitFile: (f: { source: string }) => void }, o: unknown, b: Record<string, unknown>) => void };
    let sw = '';
    plugin.generateBundle.call({ emitFile: (f) => { sw = f.source; } }, {}, {
      'assets/inter-latin-wght-normal-x.woff2': { type: 'asset', source: 'font' },
      'assets/index-x.js': { type: 'chunk', code: 'app' },
    });
    expect(sw).toContain('/assets/inter-latin-wght-normal-x.woff2');
    expect(sw).toContain("u.pathname.startsWith('/api/')"); // PWA-01: la exclusión de la API no cambia
  });
});
