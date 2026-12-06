// Lanzador de EJEMPLO de la API para operar CC/CSP y acciones en IBKR y Webull (solo PAPER / sandbox).
// Existe porque `LOCAL_OPTIONS_BROKERS` se lee SOLO del entorno del proceso (nunca del .env): si la pone en el .env, no hace nada.
//
// Uso (desde la raíz del repo, con la API ya compilada: `npm run build:api`):
//   node scripts/local/api-con-brokers.mjs [--env <ruta a un .env>] [--puerto 3000] [--origen http://127.0.0.1:5173]
//                                          [--brokers ALPACA,WEBULL,IBKR] [--abrir-compuerta]
//
// Por seguridad, SIN `--abrir-compuerta` fuerza la compuerta P-1 cerrada en este proceso (ninguna orden se transmite) y aborta si
// no puede garantizarlo. Con `--abrir-compuerta` la deja abierta: cada orden sigue exigiendo su confirmación en la pantalla.
// Aborta siempre si Alpaca no está en PAPER. No copia, imprime ni modifica ningún .env ni credencial.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback; };
const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../projects/rest-api/options_api');
const dist = (p) => pathToFileURL(path.join(apiDir, 'dist', p)).href;
const fail = (reason, extra = {}) => { console.error(JSON.stringify({ status: 'ABORTADO', reason, ...extra })); process.exit(9); };

if (!fs.existsSync(path.join(apiDir, 'dist', 'index.js'))) fail('La API no está compilada: ejecute `npm run build:api` en la raíz del repositorio.');

// 1) Entorno: el .env por omisión es projects/rest-api/options_api/.env (lo lee la API). `--env` carga OTRO archivo solo en memoria.
const envFile = opt('env');
if (envFile) {
  const require = createRequire(path.join(apiDir, 'package.json'));
  if (fs.existsSync(path.join(apiDir, '.env'))) fail('Hay un .env en options_api y también se pidió --env: use solo uno para no mezclar configuraciones.');
  Object.assign(process.env, require('dotenv').parse(fs.readFileSync(path.resolve(envFile))));
}
const openGate = args.includes('--abrir-compuerta');
const brokers = opt('brokers', 'ALPACA,WEBULL,IBKR');
Object.assign(process.env, {
  HOST: '127.0.0.1', PORT: String(opt('puerto', process.env.PORT ?? '3000')),
  AUTH_COOKIE_ORIGIN: opt('origen', process.env.AUTH_COOKIE_ORIGIN ?? 'http://127.0.0.1:5173'),
  LOCAL_OPTIONS_BROKERS: brokers,
});
if (process.env.NODE_ENV === 'test') process.env.NODE_ENV = 'development';
if (!openGate) Object.assign(process.env, { ENABLE_ORDER_TRANSMISSION: 'false', TRANSMISSION_GATE_OPEN: 'false' });

// 2) Comprobaciones ANTES de arrancar.
const { loadEnvironment, isOrderTransmissionEnabled, getLocalOptionsBrokers } = await import(dist('config/envLoader.js'));
const loaded = loadEnvironment();
const checks = {
  compuertaAbierta: isOrderTransmissionEnabled(),
  brokersHabilitadosParaOpciones: [...getLocalOptionsBrokers()],
  alpacaEnvironment: loaded.ALPACA_ENVIRONMENT ?? '(sin definir)',
};
if (String(checks.alpacaEnvironment).toUpperCase() !== 'PAPER' && loaded.ALPACA_ENABLED === 'true') fail('Alpaca no está en PAPER (ALPACA_ENVIRONMENT).', { checks });
if (!openGate && checks.compuertaAbierta) fail('No se pudo garantizar la compuerta P-1 cerrada en este proceso.', { checks });
if (openGate && !checks.compuertaAbierta) fail('Se pidió --abrir-compuerta pero la compuerta no quedó abierta.', { checks });

// 3) Arranque.
const { bootstrap } = await import(dist('index.js'));
const runtime = bootstrap();
const result = await runtime.started;
console.log(JSON.stringify({ pid: process.pid, port: Number(process.env.PORT), ...result, perfil: loaded.INTEGRATION_PROFILE, transmision: openGate ? 'P-1 ABIERTA (PAPER)' : 'P-1 CERRADA', checks }));
if (result.status !== 'LISTENING') process.exit(1);
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { void runtime.stop().then(() => process.exit(0)); });
