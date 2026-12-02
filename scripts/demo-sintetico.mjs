// Demostración local EXPERIMENTAL: ejecuta el recorrido integrado con proveedores SIMULADOS y datos sintéticos.
// Sin red, sin credenciales, sin brokers, sin escrituras. Uso: npm run demo:sintetico
import { spawnSync } from 'node:child_process';
const r = spawnSync('npx', ['vitest', 'run', 'tests/e2e', '--reporter=verbose'], { stdio: 'inherit', shell: true, env: { ...process.env, SIXSEVEN_DEMO: '1' } });
process.exit(r.status ?? 1);
