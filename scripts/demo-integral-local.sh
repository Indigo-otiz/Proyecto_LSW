#!/bin/bash
# Demostración integral LOCAL de SIXSEVEN V2: la aplicación REAL (API + UI) sobre un MongoDB LOCAL, EFÍMERO y aislado
# (Docker, datos sintéticos). Sin credenciales reales, sin brokers, sin .env. No crea ninguna red Docker.
# Solo crea y elimina el contenedor «sixseven-demoapp-mongo» marcado con la etiqueta de ESTA ejecución; no toca recursos ajenos.
#
# Aislamiento: antes de arrancar comprueba que 3000, 5180 y 57057 estén libres (aborta sin tocar al ocupante), acredita que
# la API que arrancó ESTE script responde en /health (si su proceso muere, aborta) y carga un guard de red
# (scripts/demo-integral-guard.cjs) que bloquea, en los caminos que intercepta (fetch, dns.lookup/resolve*/Resolver y
# net.Socket.connect, o sea net/http/tls/pg/mongodb), todo destino que no sea loopback. NO cubre UDP, procesos hijo ni addons
# nativos: no es una garantía de «ningún tráfico externo». DEMO_ALLOW_EXTERNAL=1 (valor exacto) lo desactiva (necesario solo
# para probar un proveedor real de mercado; entonces no hay barrera alguna). DEMO_API_WAIT/DEMO_UI_WAIT ajustan las esperas.
#
# LÍMITE: el almacén PostgreSQL/Supabase NO es demostrable en local. SUPABASE_URL debe tener un host *.supabase.co
# (persistenceProfile.ts); aquí se usa un MARCADOR sintáctico. Si se elige PostgreSQL por error, la API INTENTA consultar
# ese host: con el guard activo se bloquea ANTES de resolver DNS (queda registrado «demoGuard» en el log de la API); sin guard
# se emitiría una consulta DNS a Internet. No elegir PostgreSQL durante la demo. El script no llama al registro bilateral:
# siembra un usuario sintético directo en el MongoDB local (misma función hash de la API) y se entra eligiendo MongoDB.
#
# Uso: bash scripts/demo-integral-local.sh   → API en :3000 y UI en :5180; Ctrl+C detiene y limpia.
set -e
cd "$(dirname "$0")/.."
N=sixseven-demoapp; MP=57057; API=3000; UI=5180
RUN="$$-$(date +%s)"
DEMO_EMAIL="demo.profesor@example.test"; DEMO_PASSWORD="Demo-Local-2026!"
busy() { node -e "const n=require('net');let o=0;const t=h=>{const s=n.connect({port:$1,host:h});s.setTimeout(700);s.on('connect',()=>{process.exit(1)});s.on('error',()=>{if(++o===2)process.exit(0)});s.on('timeout',()=>{s.destroy()})};t('127.0.0.1');t('::1')"; }
for p in $API $UI $MP; do
  if ! busy $p; then echo "Puerto $p ocupado por otro proceso; aborto sin tocarlo."; exit 3; fi
done
if docker container inspect $N-mongo >/dev/null 2>&1; then echo "Recurso existente: $N-mongo; no se toca"; exit 2; fi
PIDS=""; STARTED=""
cleanup() {
  trap - EXIT INT TERM
  for p in $PIDS; do kill "$p" >/dev/null 2>&1 || true; done
  [ -n "$STARTED" ] && docker rm -f $(docker ps -aq --filter "label=sixseven.demoapp.run=$RUN") >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
docker run -d --name $N-mongo --label "sixseven.demoapp.run=$RUN" -p 127.0.0.1:$MP:27017 mongo:7.0.24 >/dev/null
STARTED=1
for i in $(seq 40); do docker exec $N-mongo mongosh --quiet --eval 'db.runCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
npm run build:api >/dev/null
MONGODB_URI="mongodb://127.0.0.1:$MP/?directConnection=true" DEMO_EMAIL="$DEMO_EMAIL" DEMO_PASSWORD="$DEMO_PASSWORD" node --input-type=module -e "
import { createRequire } from 'node:module'; import crypto from 'node:crypto';
const { MongoClient } = createRequire(process.cwd() + '/projects/rest-api/options_api/package.json')('mongodb');
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('sixseven_demoapp');
const hash = crypto.createHash('sha256').update(process.env.DEMO_PASSWORD + 'sixseven_salt_2026').digest('hex');
await db.collection('users').updateOne({ email: process.env.DEMO_EMAIL }, { \$set: { globalUserId: crypto.randomUUID(), email: process.env.DEMO_EMAIL, displayName: 'Demo Profesor', passwordHash: hash, role: 'USER', v2AdmissionState: 'ADMITTED', updatedAt: new Date(), brokerAccounts: [] } }, { upsert: true });
await c.close();"
NODE_OPTIONS="--require ./scripts/demo-integral-guard.cjs" \
PORT=$API HOST=127.0.0.1 NODE_ENV=development INTEGRATION_PROFILE=F2A_PERSISTENCE SUPABASE_ENABLED=true MONGODB_ENABLED=true \
  SUPABASE_URL="https://marcador-local-no-contactado.supabase.co" SUPABASE_SERVICE_ROLE_KEY="marcador-local" \
  SUPABASE_DB_URL="postgres://marcador:marcador@127.0.0.1:1/marcador" \
  MONGODB_URI="mongodb://127.0.0.1:$MP/?directConnection=true" MONGODB_DATABASE=sixseven_demoapp \
  SESSION_SIGNING_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" \
  CREDENTIAL_ENCRYPTION_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" \
  node projects/rest-api/options_api/dist/index.js &
APIPID=$!; PIDS="$PIDS $APIPID"
up=""
for i in $(seq "${DEMO_API_WAIT:-60}"); do
  kill -0 $APIPID 2>/dev/null || { echo "La API de la demo terminó al arrancar; aborto."; exit 4; }
  curl -s -m 2 http://127.0.0.1:$API/api/v1/health 2>/dev/null | grep -q '"status":"UP"' && { up=1; break; }
  sleep 1
done
[ -n "$up" ] || { echo "La API de la demo no respondió /health en ${DEMO_API_WAIT:-60} s; aborto."; exit 4; }
(cd projects/frontend/options-ui && exec npx vite --port $UI --strictPort) &
UIPID=$!; PIDS="$PIDS $UIPID"
uiup=""
for i in $(seq "${DEMO_UI_WAIT:-30}"); do
  kill -0 $UIPID 2>/dev/null || { echo "La UI terminó al arrancar; aborto."; exit 4; }
  curl -s -m 2 -o /dev/null http://localhost:$UI/ 2>/dev/null && { uiup=1; break; }
  sleep 1
done
[ -n "$uiup" ] || { echo "La UI no respondió en ${DEMO_UI_WAIT:-30} s; aborto."; exit 4; }
echo "API http://127.0.0.1:$API  ·  UI http://localhost:$UI  ·  usuario sintético: $DEMO_EMAIL / $DEMO_PASSWORD (almacén MongoDB; no elegir PostgreSQL)  ·  Ctrl+C detiene y limpia"
wait
