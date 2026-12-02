import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const featuresDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const uiRoot = path.resolve(featuresDir, '..', '..');

describe('Setup y dependencias de visualización (task 1.1 / 1.2 / 1.4)', () => {
  it('options-ui declara lightweight-charts ^5.0.3 y @sixseven/quant-core', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(uiRoot, 'package.json'), 'utf8'));
    expect(pkg.dependencies['lightweight-charts']).toBe('^5.0.3');
    expect(pkg.dependencies['@sixseven/quant-core']).toBe('*');
  });

  it('existen la estructura de features y sus archivos base', () => {
    const expected = [
      'charts/chartTypes.ts', 'charts/markerAdapter.ts', 'charts/LightweightCandleChart.tsx',
      'confluence/confluenceTypes.ts', 'confluence/confluenceAdapter.ts', 'confluence/coreProvider.ts', 'confluence/ConfluenceToggles.tsx',
      'screener/screenerTypes.ts', 'screener/OpportunityScreenerMode1.tsx', 'screener/AssetDetailMode2.tsx',
      'screener/StrategyRecommenderMode3.tsx', 'screener/CoreDiagnosisCard.tsx', 'screener/OrderPreviewModal.tsx',
      'explainer/AiExplainerDrawer.tsx',
    ];
    for (const file of expected) expect(fs.existsSync(path.join(featuresDir, file)), file).toBe(true);
  });

  it('los siete plugins se importan desde el punto de entrada público y no están registrados', async () => {
    const mod = await import('@sixseven/quant-core/cores');
    const plugins = [mod.strategyPropiaCore, mod.technicalCore, mod.indicadoresPlugin, mod.fundamentalCore, mod.institucionalCore, mod.noticiasPlugin, mod.monteCarloPlugin];
    expect(plugins.map((p) => p.id).sort()).toEqual(
      ['ESTRATEGIA_PROPIA', 'FUNDAMENTAL', 'INDICADORES', 'INSTITUCIONAL', 'MONTE_CARLO', 'NOTICIAS', 'TECNICO']);
    for (const p of plugins) expect(typeof p.evaluate).toBe('function');
    expect(mod.coreRegistry.size).toBe(0); // importar no registra nada
  }, 30000);

  it('ningún módulo de la UI usa rutas internas no declaradas de quant-core', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const file of walk(path.join(uiRoot, 'src')).filter((f) => /\.tsx?$/.test(f))) {
      const text = fs.readFileSync(file, 'utf8');
      expect(/@sixseven\/quant-core\/(dist|src)|quant-core\/src/.test(text), file).toBe(false);
      for (const m of text.matchAll(/from\s+'(@sixseven\/quant-core[^']*)'/g)) {
        expect(['@sixseven/quant-core/cores', '@sixseven/quant-core'], file).toContain(m[1]);
      }
    }
  });
});
