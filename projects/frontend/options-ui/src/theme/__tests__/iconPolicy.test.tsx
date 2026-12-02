// VID-07 / S2: sin emojis ni glifos usados como iconos en textos y controles propios; iconos SVG accesibles.
// La comprobación es estática y acotada al código de la interfaz (sin comentarios ni pruebas): no filtra datos en
// ejecución. Los caracteres con significado textual, matemático o financiero se conservan (decisión S2 de design).
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as Icons from '../../components/icons';
import { AppProvider } from '../../context/AppContext';
import { Header } from '../../components/Header';

const root = [process.cwd(), join(process.cwd(), 'projects/frontend/options-ui')].find((p) => existsSync(join(p, 'index.html')))!;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** Quita comentarios de bloque y de línea (sin tocar `://` de las URL). */
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

const files = sourceFiles(join(root, 'src')).map((path) => ({ path: relative(root, path), code: stripComments(readFileSync(path, 'utf8')) }));

/** Glifos que en la interfaz funcionaban como iconos de presentación (S2), más los del inventario de UI-2a. */
const ICON_GLYPHS = ['✓', '✕', '▲', '▼', '○', '↻', '↗', '←', '↓', '☀', '☾', '⏳', '⚙', '⚡', '⭐', '⚠'];
/** Caracteres con significado textual, matemático o financiero: se conservan (S2). */
const SEMANTIC = ['→', '−', '%', '±', '≥', '≤', '·', '$', 'Δ', '€'];
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

const offenders = (test: (line: string) => boolean) =>
  files.flatMap(({ path, code }) => code.split('\n').flatMap((line, i) => (test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 80)}`] : [])));

describe('VID-07 · caracteres según su función', () => {
  it('ningún texto ni control propio contiene emojis pictóricos', () => {
    expect(offenders((line) => PICTOGRAPHIC.test(line))).toEqual([]);
  });

  it('ningún texto ni control propio usa glifos como iconos de presentación', () => {
    expect(offenders((line) => ICON_GLYPHS.some((g) => line.includes(g)))).toEqual([]);
  });

  it('la política no prohíbe caracteres semánticos y estos siguen presentes donde tienen significado', () => {
    for (const c of SEMANTIC) {
      expect(ICON_GLYPHS).not.toContain(c);
      expect(PICTOGRAPHIC.test(c)).toBe(false);
    }
    // El conector de sustitución de contrato se conserva tal cual (lo comprueban también las pruebas de coresIndependence).
    expect(files.find((f) => f.path.endsWith('AssetDetailMode2.tsx'))!.code).toContain('→ evaluado');
  });
});

describe('VID-07 · iconos SVG accesibles', () => {
  it('cada icono del catálogo es decorativo, no enfocable y usa currentColor', () => {
    const entries = Object.entries(Icons);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, Icon] of entries) {
      const { container, unmount } = render(<Icon />);
      const svg = container.querySelector('svg')!;
      expect(svg, name).not.toBeNull();
      expect(svg.getAttribute('aria-hidden'), name).toBe('true');
      expect(svg.getAttribute('focusable'), name).toBe('false');
      expect(svg.getAttribute('stroke'), name).toBe('currentColor');
      unmount();
    }
  });

  it('todo botón cuyo único contenido es un icono de cerrar lleva nombre accesible', () => {
    const missing = files.flatMap(({ path, code }) => {
      const out: string[] = [];
      for (let i = code.indexOf('<IconClose'); i >= 0; i = code.indexOf('<IconClose', i + 1)) {
        const open = Math.max(code.lastIndexOf('<button', i), code.lastIndexOf('<Button', i));
        if (open < 0 || !code.slice(open, i).includes('aria-label')) out.push(`${path}@${i}`);
      }
      return out;
    });
    expect(missing).toEqual([]);
  });

  it('el botón de tema tiene nombre accesible y su icono queda oculto', () => {
    const { getByTitle } = render(<AppProvider><Header /></AppProvider>);
    const button = getByTitle('Cambiar Tema');
    expect(button.getAttribute('aria-label')).toMatch(/^Cambiar a tema (claro|oscuro)$/);
    expect(button.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(button.textContent).toBe('');
  });
});
