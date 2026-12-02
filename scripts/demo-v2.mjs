// Demostración con datos SINTÉTICOS; evaluadores reales, proveedores/puertos simulados. No opera ni despliega.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function summarize(exitCode, cases) {
  const count = status => cases.filter(c => c.status === status).length;
  const passed = count('passed'), failed = count('failed'), skipped = count('pending') + count('skipped'), todo = count('todo');
  const unknown = cases.length - passed - failed - skipped - todo;
  return { exitCode, passed, failed, skipped, todo, limitationPasses: cases.filter(c => c.status === 'passed' && c.name.includes('[LIMITACION ACTUAL')).length,
    regressionPasses: cases.filter(c => c.status === 'passed' && c.name.includes('[REGRESION #')).length,
    ok: exitCode === 0 && failed === 0 && unknown === 0 };
}

function main() {
  if (process.argv.length > 2) throw new Error('Sin argumentos. Para almacenes reales locales: bash scripts/demo-v2-local.sh.');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const out = join(root, '.cache/demo-v2'); mkdirSync(out, { recursive: true });
  const phases = [
    { id: 'http-cores', layer: 'HTTP loopback real + cores reales; proveedores y puertos sintéticos', args: ['tests/e2e/defaultStartup.test.ts', 'tests/e2e/syntheticPipeline.test.ts', 'tests/e2e/demo/coreMatrix.test.ts', 'tests/e2e/demo/storeHttp.test.ts', 'tests/e2e/demo/report.test.ts', 'tests/f2a/feedProviderResolver.test.ts', 'tests/f2a/marketGeneralHeaders.test.ts'] },
    { id: 'ui-cores-reales', layer: 'React/JSDOM y LocalCoreEvaluationProvider real; gráfico, feeds y transporte simulados; no Chromium', args: ['--config', 'projects/frontend/options-ui/vite.config.ts', 'tests/e2e/demo/modes.test.tsx'] },
    { id: 'ui-regresiones-dobles', layer: 'Regresiones existentes de interacción/presentación: incluyen evaluadores simulados que devuelven DTO PASS; NO acreditan resultados financieros ni funciones pendientes', args: ['--config', 'projects/frontend/options-ui/vite.config.ts', 'projects/frontend/options-ui/src/features/__tests__/coresIndependence.test.tsx', 'projects/frontend/options-ui/src/features/__tests__/marketDataIntegration.test.tsx', 'tests/f2a/connectionsMarket.test.ts'] },
    { id: 'almacenes-optin', layer: 'PostgreSQL/PostgREST/MongoDB locales desechables, solo con variables opt-in; SKIP si faltan', args: ['tests/f2a/marketProvidersLocal.test.ts', 'tests/f2a/catalogsPostgresLocal.test.ts'] },
  ];
  const results = phases.map(phase => {
    const json = join(out, `${phase.id}.json`);
    rmSync(json, { force: true }); // Una ejecución fallida no puede reutilizar el informe anterior.
    const args = ['node_modules/vitest/vitest.mjs', 'run', ...phase.args, '--reporter=default', '--reporter=json', `--outputFile.json=${json}`];
    const child = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    writeFileSync(join(out, `${phase.id}.log`), (child.stdout ?? '') + (child.stderr ?? '') + (child.error?.message ?? ''));
    try {
      const report = JSON.parse(readFileSync(json, 'utf8'));
      const cases = report.testResults.flatMap(file => (file.assertionResults ?? []).map(test => ({ name: test.fullName, status: test.status })));
      const summary = summarize(child.status ?? 1, cases);
      return { id: phase.id, layer: phase.layer, command: ['node', ...args], ...summary, ok: summary.ok && report.success === true, cases };
    } catch (error) {
      return { id: phase.id, layer: phase.layer, command: ['node', ...args], ...summarize(child.status ?? 1, []), ok: false, error: String(error), cases: [] };
    }
  });
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  // Sin repositorio Git (p. ej. una copia entregada sin historial) la revisión no es verificable por diseño y no condiciona el éxito; con `.git` presente se exige como antes.
  const hasGit = existsSync(join(root, '.git'));
  const revision = git('rev-parse', 'HEAD'), status = git('status', '--porcelain');
  const gitOk = hasGit ? revision.status === 0 && status.status === 0 : true;
  const report = { label: 'DATOS SINTETICOS / PROVEEDORES SIMULADOS / NO OPERAR', generatedAt: new Date().toISOString(), revision: revision.status === 0 ? revision.stdout.trim() : (hasGit ? 'NO_VERIFICABLE' : 'SIN_GIT'), dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
    environment: { node: process.version, platform: `${process.platform}-${process.arch}` }, success: results.every(p => p.ok) && gitOk, skippedCases: results.reduce((n, p) => n + p.skipped, 0), complete: results.every(p => p.skipped === 0), phases: results };
  writeFileSync(join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
  const table = ['| Fase | PASS | FAIL | SKIP | TODO | Exit | Estado |', '| --- | ---: | ---: | ---: | ---: | ---: | --- |', ...results.map(p => `| ${p.id} | ${p.passed} | ${p.failed} | ${p.skipped} | ${p.todo} | ${p.exitCode} | ${p.ok ? 'OK' : 'ERROR'} |`)];
  const summary = `# ${report.label}\n\nRevision: ${report.revision}; dirty=${report.dirty}; complete=${report.complete} (SKIP=${report.skippedCases}; complete=false indica que hay casos omitidos, p. ej. almacenes sin opt-in).\n\n${table.join('\n')}\n\nPASS de prueba no significa voto financiero PASS. Los casos REGRESION verifican comportamientos ya corregidos e integrados en main (p. ej. #103); los casos LIMITACION ACTUAL, si existen, reproducen pendientes reales y no los resuelven.\n\n${results.map(p => `- ${p.id}: ${p.layer}`).join('\n')}\n\nLos SKIP, incluidos los almacenes opt-in omitidos, no están acreditados. Fuera: brokers reales, PAPER/LIVE, RLS remoto, journal y migraciones.\n`;
  writeFileSync(join(out, 'summary.md'), summary); console.log(summary);
  process.exitCode = report.success ? 0 : 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
